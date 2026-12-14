import { execFile } from 'node:child_process'

import { isMac, isSshSession } from '../session.mts'
import { headerFps } from './art.mts'

// iTerm2's iTermUpdateCadenceController uses a separate foreground rate in
// alternate-screen apps. Kitty graphics has no presentation timestamps.
export function terminalFps(
  displays: string,
  power: string,
  preferences: Record<string, string>,
  interactive: boolean,
  arm: boolean,
): number {
  const rates = Array.from(
    displays.matchAll(
      /"_spdisplays_resolution"\s*:\s*"[^"]*?@\s*([\d.]+)Hz/giu,
    ),
    match => Math.round(Number(match[1])),
  )
  // A tty cannot tell us which screen hosts its window.
  const hz = rates.length ? Math.min(...rates) : 60
  const adaptive =
    preferences['UseAdaptiveFrameRate'] !== '0' &&
    (!interactive ||
      preferences['DisableAdaptiveFrameRateInInteractiveApps'] === '0')
  const rate = adaptive
    ? Number(preferences['MaximumFrameRate']) || 60
    : (Number(preferences['ActiveUpdateCadence']) || 60) *
      (arm && hz >= 120 ? 2 : 1)
  const lowPower = /^\s*(?:lowpowermode|powermode)\s+1\s*$/mu.test(power)
  return Math.max(
    1,
    Math.min(
      headerFps,
      hz,
      rate,
      lowPower ? Number(preferences['LowPowerModeFrameRate']) || 30 : headerFps,
    ),
  )
}

function probe(file: string, ...args: string[]) {
  return new Promise<string>(resolve => {
    const child = execFile(
      file,
      args,
      { maxBuffer: 256 * 1024 },
      (error, stdout) => {
        clearTimeout(timer)
        resolve(error ? '' : stdout.trim())
      },
    )
    // A display probe must never keep a short command alive.
    // A failed spawn has no PID while its error callback is still queued.
    const timer = child.pid
      ? setTimeout(() => child.kill(), 700).unref()
      : undefined
    child.unref()
    child.stdin?.destroy()
    for (const pipe of [child.stdout, child.stderr]) {
      if (pipe && 'unref' in pipe && typeof pipe.unref === 'function') {
        pipe.unref()
      }
    }
  }).catch(() => '')
}

export function canProbeDisplay(env: NodeJS.ProcessEnv) {
  return (
    isMac &&
    env['TERM_PROGRAM'] === 'iTerm.app' &&
    !isSshSession(env) &&
    !env['CI'] &&
    !env['NO_MOTION']
  )
}

export async function detectTerminalFps(
  interactive: boolean,
  env = process.env,
) {
  if (!canProbeDisplay(env)) {
    return 60
  }
  const keys = [
    'UseAdaptiveFrameRate',
    'DisableAdaptiveFrameRateInInteractiveApps',
    'MaximumFrameRate',
    'ActiveUpdateCadence',
    'LowPowerModeFrameRate',
  ]
  const [displays, power, settings] = await Promise.all([
    probe('/usr/sbin/system_profiler', 'SPDisplaysDataType', '-json'),
    probe('/usr/bin/pmset', '-g'),
    Promise.all(
      keys.map(async key => [
        key,
        await probe('/usr/bin/defaults', 'read', 'com.googlecode.iterm2', key),
      ]),
    ),
  ])
  return terminalFps(
    displays,
    power,
    Object.fromEntries(settings),
    interactive,
    process.arch === 'arm64',
  )
}

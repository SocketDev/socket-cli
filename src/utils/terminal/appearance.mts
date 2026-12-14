import { execFile } from 'node:child_process'

import { isMac, isSshSession } from './session.mts'

type Appearance = 'light' | 'dark'
export type SystemAppearanceReader = () => Promise<Appearance | undefined>

// Choose a reader once per help session. Remote sessions use the client
// terminal's theme rather than the host operating system's preference.
export function createSystemAppearanceReader(
  env = process.env,
): SystemAppearanceReader | undefined {
  if (!isMac || isSshSession(env)) {
    return undefined
  }
  // Use a stable locale for the missing-key diagnostic from defaults.
  const options = { timeout: 300, env: { HOME: env['HOME'], LC_ALL: 'C' } }
  return () =>
    new Promise(resolve => {
      execFile(
        '/usr/bin/defaults',
        ['read', '-g', 'AppleInterfaceStyle'],
        options,
        (error, stdout, stderr) => {
          if (error) {
            const missing =
              error.code === 1 &&
              stderr.includes('AppleInterfaceStyle') &&
              (stderr.includes('Could not find key') ||
                stderr.includes('does not exist'))
            resolve(missing ? 'light' : undefined)
            return
          }
          const value = stdout.trim().toLowerCase()
          resolve(value === 'dark' || value === 'light' ? value : undefined)
        },
      )
    })
}

export function watchSystemAppearance(
  initial: Appearance | undefined,
  onChange: (next: Appearance) => void,
  read: SystemAppearanceReader,
) {
  let current = initial
  let stopped = false
  let timer = schedule()

  function schedule() {
    return setTimeout(() => void poll(), 1000).unref()
  }

  async function poll() {
    const next = await read()
    if (stopped) {
      return
    }
    if (next && next !== current) {
      current = next
      onChange(next)
    }
    timer = schedule()
  }

  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

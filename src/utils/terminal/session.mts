import { isAgent } from 'std-env'

import { isSeaBuild } from '../../build-target.mts'
import { snapshotEnv } from '../env.mts'

export const isMac = process.platform === 'darwin'

export function getTerminalEnv(env = process.env) {
  return snapshotEnv(
    [
      'CI',
      'HOME',
      'NO_COLOR',
      'NO_MOTION',
      'SSH_CONNECTION',
      'SSH_TTY',
      'STY',
      'TERM',
      'TERM_PROGRAM',
      'TERM_PROGRAM_VERSION',
      'TMUX',
    ],
    env,
  )
}

export function isSshSession(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env['SSH_CONNECTION'] || env['SSH_TTY'])
}

// std-env detects the invoking agent once at startup. Keep npm v1 unchanged.
export const isAgentSession = isSeaBuild() && isAgent

export let nonInteractive = false

// Set once from Socket's parsed flags. Forwarded arguments belong to the tool.
export function configureInteraction(flags: Record<string, unknown>) {
  nonInteractive =
    isSeaBuild() &&
    (isAgentSession ||
      Boolean(process.env['CI']) ||
      flags['noInteractive'] === true ||
      flags['interactive'] === false)
}

export function canUseNativeUi() {
  return !nonInteractive && process.stdin.isTTY && process.stdout.isTTY
}

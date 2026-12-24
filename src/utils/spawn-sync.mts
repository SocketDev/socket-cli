import { spawnSync as spawnProcessSync } from './spawn-platform.mts'
import { stripAnsi } from './strings.mts'

import type { SpawnSyncOptions } from './spawn.mts'
import type { SpawnSyncReturns } from 'node:child_process'

export function spawnSync(
  command: string,
  args?: string[] | readonly string[],
  options?: SpawnSyncOptions,
): SpawnSyncReturns<string | Buffer> {
  const { stripAnsi: shouldStripAnsi = true, ...rawOptions } = options ?? {}
  const stdioString = rawOptions.stdioString !== false
  const result = spawnProcessSync(command, args, {
    encoding: stdioString ? 'utf8' : 'buffer',
    ...rawOptions,
    shell: false,
  })
  if (stdioString) {
    if (result.stdout) {
      result.stdout = result.stdout.toString().trim()
    }
    if (result.stderr) {
      result.stderr = result.stderr.toString().trim()
    }
    if (shouldStripAnsi) {
      if (typeof result.stdout === 'string') {
        result.stdout = stripAnsi(result.stdout)
      }
      if (typeof result.stderr === 'string') {
        result.stderr = stripAnsi(result.stderr)
      }
    }
  }
  return result as SpawnSyncReturns<string | Buffer>
}

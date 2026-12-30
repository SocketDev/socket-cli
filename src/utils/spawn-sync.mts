import { spawnEnv } from './spawn-env.mts'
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
    env: spawnEnv(rawOptions.env),
  })
  if (stdioString) {
    if (result.stdout) {
      result.stdout = result.stdout.toString()
    }
    if (result.stderr) {
      result.stderr = result.stderr.toString()
    }
    if (typeof result.stdout === 'string') {
      result.stdout = (
        shouldStripAnsi ? stripAnsi(result.stdout) : result.stdout
      ).trim()
    }
    if (typeof result.stderr === 'string') {
      result.stderr = (
        shouldStripAnsi ? stripAnsi(result.stderr) : result.stderr
      ).trim()
    }
  }
  return result as SpawnSyncReturns<string | Buffer>
}

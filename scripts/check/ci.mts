import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const CHECKS = [
  'check:actions',
  'check:assets',
  'test:assets',
  'check:coana-release',
  'check:installer',
  'check:lint',
] as const

export function runCiChecks(): number {
  for (let i = 0; i < CHECKS.length; i += 1) {
    const check = CHECKS[i]!
    const result = spawnSync('pnpm', ['run', check], {
      cwd: ROOT,
      shell: process.platform === 'win32',
      stdio: 'inherit',
    })
    if (result.error) {
      throw new Error(`Could not start ${check}.`, { cause: result.error })
    }
    if (result.status !== 0) {
      return result.status ?? 1
    }
  }
  return 0
}

if (isMainModule(import.meta.url)) {
  runMain(runCiChecks, {
    describe: 'Runs the CI checks in order and stops on the first failure.',
    help: 'Usage: pnpm run check:ci',
  })
}

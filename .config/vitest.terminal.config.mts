import { fileURLToPath } from 'node:url'

import { resolveSnapshotPath } from './snapshot-path.mts'

import type { UserConfig } from 'vitest/config'

export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  resolve: { preserveSymlinks: false },
  test: {
    resolveSnapshotPath,
    // Keep terminal processes and rasterizers from competing on Windows CI.
    ...(process.platform === 'win32' && process.env.CI
      ? { maxWorkers: 1 }
      : {}),
    globalSetup: ['./test/lib/termless/build-cli.mts'],
    env: process.argv.some(arg => arg === '--update' || arg === '-u')
      ? { SOCKET_CLI_NATIVE_TEST_UPDATE_SNAPSHOTS: 'true' }
      : {},
    include: [
      'test/e2e/termless.test.mts',
      'test/e2e/tui.npm.test.mts',
      'test/e2e/src/utils/self-update.e2e.test.mts',
      'test/unit/scripts/test/native/harness.test.mts',
      'test/unit/scripts/test/terminal/output.test.mts',
      'test/unit/scripts/test/termless/animation.test.mts',
      'test/unit/scripts/test/termless/svgo.test.mts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/worktrees/**'],
  },
} satisfies UserConfig

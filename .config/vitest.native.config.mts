import { fileURLToPath } from 'node:url'

import { resolveSnapshotPath } from './snapshot-path.mts'
import { NATIVE_TEST_GLOB } from '../scripts/paths/terminal-tests.mts'

import type { UserConfig } from 'vitest/config'

if (!process.env['SOCKET_CLI_NATIVE_TEST_BINARY']) {
  throw new Error('Use pnpm test:sea to stage the compiled SEA test binary')
}

export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  resolve: {
    preserveSymlinks: false,
  },
  test: {
    resolveSnapshotPath,
    // These tests run a native executable and may invoke npm exec/npx or pnpm
    // dlx. Serialize files to protect both package managers' shared caches.
    fileParallelism: false,
    // Shared suites launch the CLI through spawnSocketCli. Keep package
    // layout, npm installer, and source-module tests in their original lanes.
    include: [
      NATIVE_TEST_GLOB,
      'test/integration/migration/python-cli.integration.test.mts',
      'test/integration/src/commands/cli.test.mts',
      'test/integration/src/commands/fix/cmd-fix.integration.test.mts',
      'test/integration/src/commands/json/cmd-json.test.mts',
      'test/integration/src/commands/manifest/cmd-manifest-auto.test.mts',
      'test/integration/src/commands/scan/*.integration.test.mts',
      'test/e2e/src/commands/fix/cmd-fix.e2e.test.mts',
      'test/e2e/src/commands/manifest/bazel/bazel-native.e2e.test.mts',
      'test/e2e/src/commands/scan/cmd-scan-reach.e2e.test.mts',
      'test/e2e/src/test/cli-build.e2e.test.mts',
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '.claude/worktrees/**',
      '.pnpm-store/**',
      '**/.{idea,git,cache,output,temp}/**',
      'test/fixtures/**',
    ],
  },
} satisfies UserConfig

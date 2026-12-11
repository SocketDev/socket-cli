import { fileURLToPath } from 'node:url'

import { resolveSnapshotPath } from './snapshot-path.mts'
import { NATIVE_TEST_GLOB } from '../scripts/paths/terminal-tests.mts'

import type { UserConfig } from 'vitest/config'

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
    // The integration files already execute complete CLI processes through
    // spawnSocketCli, which switches to the SEA binary in this lane.
    include: [
      NATIVE_TEST_GLOB,
      'test/integration/**/*.integration.test.mts',
      'test/integration/src/commands/cli.test.mts',
      'test/integration/src/commands/json/cmd-json.test.mts',
      'test/integration/src/commands/manifest/cmd-manifest-auto.test.mts',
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

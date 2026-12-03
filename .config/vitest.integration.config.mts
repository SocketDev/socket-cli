import { fileURLToPath } from 'node:url'

import { resolveSnapshotPath } from './snapshot-path.mts'

import type { UserConfig } from 'vitest/config'

export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  resolve: {
    preserveSymlinks: false,
  },
  test: {
    resolveSnapshotPath,
    // CLI integration tests may exercise npm exec/npx and pnpm dlx. Keep files
    // serial so they never mutate the same package-manager cache concurrently.
    fileParallelism: false,
    include: [
      'test/integration/**/*.integration.test.mts',
      'test/integration/**/*.constructed.test.mts',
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

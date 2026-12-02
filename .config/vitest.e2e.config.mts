import { fileURLToPath } from 'node:url'

import type { UserConfig } from 'vitest/config'

import { resolveSnapshotPath } from './snapshot-path.mts'

export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  resolve: {
    preserveSymlinks: false,
  },
  test: {
    resolveSnapshotPath,
    // Serialize test files to prevent concurrent npx --force invocations
    // from racing on the npm _npx cache directory.
    fileParallelism: false,
    include: ['**/*.e2e.test.mts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '.claude/worktrees/**',
      '.pnpm-store/**',
      '**/.{idea,git,cache,output,temp}/**',
    ],
    coverage: {
      exclude: [
        '**/{eslint,vitest}.config.*',
        '**/node_modules/**',
        '**/[.]**',
        '**/*.d.mts',
        '**/virtual:*',
        'coverage/**',
        'dist/**',
        'scripts/**',
        'src/**/types.mts',
        'test/**',
      ],
    },
  },
} satisfies UserConfig

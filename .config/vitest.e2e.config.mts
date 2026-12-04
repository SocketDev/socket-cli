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
    // Serialize test files to prevent concurrent npx --force invocations
    // from racing on the npm _npx cache directory.
    fileParallelism: false,
    include: ['test/e2e/**/*.e2e.test.mts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '.claude/worktrees/**',
      '.pnpm-store/**',
      '**/.{idea,git,cache,output,temp}/**',
    ],
    coverage: {
      reportsDirectory: 'coverage-e2e',
      include: ['src/**/*.mts'],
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
        '**/*.test.mts',
      ],
    },
  },
} satisfies UserConfig

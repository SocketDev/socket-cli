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
    setupFiles: ['./test/setup-offline.mts'],
    env: { NOCK_OFF: 'false', SOCKET_TEST_OFFLINE: '1' },
    // Keep the package unit lane scoped to this CLI. The checkout also contains
    // ignored upstream repositories and fleet tooling with independent deps and
    // Vitest configs; those are exercised by their own workflows.
    include: ['test/unit/**/*.test.mts'],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '.claude/worktrees/**',
      '.pnpm-store/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/{karma,rolldown,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
      // Exclude E2E tests from regular test runs.
      '**/*.e2e.test.mts',
      'test/e2e/**',
      // Designer browser tests run in the asset lane.
      'test/unit/scripts/refresh/header/editor-motion.test.mts',
      // Process-level CLI tests run in the serialized integration lane.
      '**/*.integration.test.mts',
      // Native process tests require the explicitly built SEA artifact.
      '**/*.native.test.mts',
      // Termless requires Node 23.6+; these focused UI captures run in the Node 26 lane.
      'test/unit/scripts/test/termless/animation.test.mts',
      'test/unit/scripts/test/termless/svgo.test.mts',
      'test/unit/scripts/test/native/harness.test.mts',
      'test/unit/scripts/assets/*.test.mts',
      'test/unit/scripts/refresh/header/gleam.test.mts',
      // Exclude test fixtures — directories like test/fixtures/commands/optimize/pnpm{8,9}/
      // contain full repo copies populated by `socket optimize` runs; their .test.mts
      // files would otherwise be globbed and run as if they were the real suite.
      'test/fixtures/**',
      'upstream/**',
    ],
    coverage: {
      reportsDirectory: 'coverage-unit',
      reporter: ['text', 'json', 'json-summary'],
      reportOnFailure: true,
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

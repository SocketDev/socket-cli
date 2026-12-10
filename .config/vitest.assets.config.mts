import { fileURLToPath } from 'node:url'

import type { UserConfig } from 'vitest/config'

export default {
  root: fileURLToPath(new URL('../', import.meta.url)),
  test: {
    include: [
      'test/unit/scripts/assets/*.test.mts',
      'test/unit/scripts/refresh/header/gleam.test.mts',
    ],
  },
} satisfies UserConfig

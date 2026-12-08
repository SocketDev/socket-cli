import { appendFileSync } from 'node:fs'

import { cachePnpmStore } from '../../../scripts/ci/cache-pnpm-store/index.mjs'

try {
  const hit = await cachePnpmStore(
    process.env.INPUT_MODE,
    process.env.INPUT_STORE,
    process.env.INPUT_KEY,
  )
  appendFileSync(process.env.GITHUB_OUTPUT, `cache-hit=${hit}\n`)
} catch (error) {
  console.warn('pnpm store cache unavailable:', error.message)
}

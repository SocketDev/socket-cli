import { createRequire } from 'node:module'

import { Arborist, SafeArborist } from './lib/arborist/index.mts'
import { getNpmRequire } from '../../../utils/npm-paths.mts'

const require = createRequire(import.meta.url)

export { Arborist, SafeArborist }

export function installSafeArborist() {
  // Override '@npmcli/arborist' module exports with patched variants based on
  // https://github.com/npm/cli/pull/8089.
  const cache: { [key: string]: any } = require.cache
  cache[getNpmRequire().resolve('@npmcli/arborist/lib/arborist/index.js')] = {
    exports: SafeArborist,
  }
}

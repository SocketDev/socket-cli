/** Load the complete root Socket distribution relative to the SEA VFS main. */
import { smokeTestEmbeddedArchive } from './embedded-smoke-test.mts'
import {
  isNativeCompletionMode,
  nativeCompletionRefreshArg,
} from '../paths/completion.mts'

import type { SeaSmokeTest } from './embedded-smoke-test.mts'

// The builder records its inputs in the bootstrap, outside the archive being tested.
declare const INLINED_SEA_SMOKE_TEST: SeaSmokeTest | null

// Node places the VFS main at its mount root. Expose that stable root before
// loading Socket so native payload adapters can read embedded files by path.
;(
  globalThis as typeof globalThis & { __socketSeaVfsRoot?: string }
).__socketSeaVfsRoot = __dirname

if (
  process.argv.length === 4 &&
  process.argv[2] === 'sea' &&
  process.argv[3] === 'smoke-test'
) {
  void smokeTestEmbeddedArchive(
    __dirname,
    __filename,
    INLINED_SEA_SMOKE_TEST,
  ).catch(error => {
    console.error(error)
    process.exitCode = 1
  })
} else if (
  // Keep the hook in the uncompressed bootstrap so the installer can detect it.
  process.argv[2] === nativeCompletionRefreshArg &&
  (process.argv.length !== 4 || !isNativeCompletionMode(process.argv[3]))
) {
  process.exitCode = 2
} else {
  void require('./dist/cli.js')
}

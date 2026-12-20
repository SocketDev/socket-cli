/** Load the complete root Socket distribution relative to the SEA VFS main. */
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { isAgent } from 'std-env'

import { withEmbeddedCoana } from './coana.mts'
import { runSaveDialog } from './dialog/index.mts'
import { cleanupBundledTool, getBundledTool } from './runtime.mts'
import { digestVfs } from './vfs-digest.mts'
import {
  isNativeCompletionMode,
  nativeCompletionRefreshArg,
} from '../paths/completion.mts'

// The builder records its inputs in the bootstrap, outside the archive being tested.
declare const INLINED_SEA_SMOKE_TEST: null | {
  digest: string
  coanaVersion?: string
  nodeVersion?: string
  sfwVersion?: string
  uvVersion?: string
}

// Node places the VFS main at its mount root. Expose that stable root before
// loading Socket so native payload adapters can read embedded files by path.
;(
  globalThis as typeof globalThis & { __socketSeaVfsRoot?: string }
).__socketSeaVfsRoot = __dirname

async function smokeTest(): Promise<void> {
  const seaSmokeTest = INLINED_SEA_SMOKE_TEST
  assert.ok(seaSmokeTest, 'Missing SEA build inputs for the smoke test')
  // Node adds this bootstrap at the mount root alongside the archive entries.
  const entries = (await fs.readdir(__dirname)).filter(
    name => name !== path.basename(__filename),
  )
  assert.equal(
    digestVfs(__dirname, entries),
    seaSmokeTest.digest,
    'Embedded VFS differs from build inputs',
  )
  if (seaSmokeTest.coanaVersion) {
    const { stdout } = await withEmbeddedCoana((node, wrapper) =>
      promisify(execFile)(node, [wrapper, '--version'], { timeout: 15_000 }),
    )
    assert.equal(stdout.trim(), seaSmokeTest.coanaVersion)
  }
  if (seaSmokeTest.sfwVersion) {
    const versions = await Promise.all([
      readBundledVersion('sfw'),
      readBundledVersion('sfw-free'),
    ])
    for (const output of versions) {
      assert.equal(output.trim().split(/\s+/u).at(-1), seaSmokeTest.sfwVersion)
    }
  }
  if (seaSmokeTest.uvVersion) {
    const output = await readBundledVersion('uv')
    const [name, version] = output.trim().split(/\s+/u)
    assert.equal(name, 'uv')
    assert.equal(version, seaSmokeTest.uvVersion)
    process.stdout.write(`${name} ${version}\n`)
  }
  if (seaSmokeTest.nodeVersion) {
    const output = await readBundledVersion('node')
    assert.equal(output.trim(), `v${seaSmokeTest.nodeVersion}`)
    process.stdout.write(output)
  }
  console.log('VFS smoke test passed')
}

async function readBundledVersion(
  id: 'node' | 'sfw' | 'sfw-free' | 'uv',
): Promise<string> {
  const executable = await getBundledTool(id)
  try {
    return execFileSync(executable, ['--version'], {
      encoding: 'utf8',
      timeout: 15_000,
    })
  } finally {
    await cleanupBundledTool(executable)
  }
}

if (
  process.argv.length === 4 &&
  process.argv[2] === 'sea' &&
  process.argv[3] === 'smoke-test'
) {
  void smokeTest().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
} else if (
  process.argv[2] === 'sea' &&
  process.argv[3] === 'save-dialog' &&
  process.argv.length <= 5
) {
  // Only emit the selected path. Cancel is an empty successful result.
  try {
    process.stdout.write(runSaveDialog(process.argv[4]) ?? '')
  } catch {
    process.exitCode = 1
  }
} else if (
  // Keep the hook in the uncompressed bootstrap so the installer can detect it.
  process.argv[2] === nativeCompletionRefreshArg &&
  (process.argv.length !== 4 || !isNativeCompletionMode(process.argv[3]))
) {
  process.exitCode = 2
} else {
  // Color libraries read these once when the CLI loads.
  if (process.env['CI'] || isAgent) {
    delete process.env['FORCE_COLOR']
    process.env['NO_COLOR'] = '1'
  }
  require('./dist/cli.js')
}

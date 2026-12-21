import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

import { withEmbeddedCoana } from './coana.mts'
import { cleanupBundledTool, getBundledTool } from './runtime.mts'
import { digestVfs } from './vfs-digest.mts'

export type SeaSmokeTest = {
  digest: string
  coanaVersion?: string
  nodeVersion?: string
  sfwVersion?: string
  uvVersion?: string
}

export async function smokeTestEmbeddedArchive(
  root: string,
  entrypoint: string,
  seaSmokeTest: SeaSmokeTest | null,
): Promise<void> {
  assert.ok(seaSmokeTest, 'Missing SEA build inputs for the smoke test')
  // Node adds this bootstrap at the mount root alongside the archive entries.
  const entries = (await fs.readdir(root)).filter(
    name => name !== path.basename(entrypoint),
  )
  assert.equal(
    digestVfs(root, entries),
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

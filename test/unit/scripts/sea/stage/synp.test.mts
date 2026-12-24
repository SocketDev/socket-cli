import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { stageSynp } from '../../../../../scripts/sea/stage/synp.mts'

const roots: string[] = []

async function createFixture(): Promise<{
  packageRoot: string
  repositoryRoot: string
  stageRoot: string
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'synp-stage-test-'))
  roots.push(root)
  const packageRoot = path.join(root, 'node_modules/synp')
  const repositoryRoot = path.join(root, 'repo')
  const stageRoot = path.join(root, 'stage')
  await fs.mkdir(packageRoot, { recursive: true })
  await fs.mkdir(repositoryRoot, { recursive: true })
  await fs.mkdir(stageRoot, { recursive: true })
  await fs.writeFile(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: 'synp', version: '1.1.0', license: 'MIT' }),
  )
  await fs.writeFile(path.join(packageRoot, 'LICENSE.md'), 'Synp license')
  return { packageRoot, repositoryRoot, stageRoot }
}

function runRolldownWithInventory(packages = []) {
  return async ({ outputRoot }: { outputRoot: string }): Promise<void> => {
    await fs.mkdir(path.join(outputRoot, 'bin'), { recursive: true })
    await fs.writeFile(path.join(outputRoot, 'bin/synp.js'), 'bundled worker')
    await fs.writeFile(
      path.join(outputRoot, 'THIRD-PARTY-NOTICES.json'),
      JSON.stringify({ packages, obligations: ['review upstream notices'] }),
    )
  }
}

async function runRolldownWithSymlink({ outputRoot }: { outputRoot: string }) {
  await fs.mkdir(path.join(outputRoot, 'bin'), { recursive: true })
  await fs.writeFile(path.join(outputRoot, 'bin/synp.js'), 'worker')
  await fs.writeFile(
    path.join(outputRoot, 'THIRD-PARTY-NOTICES.json'),
    JSON.stringify({ packages: [], obligations: [] }),
  )
  await fs.symlink('synp.js', path.join(outputRoot, 'bin/worker-link'))
}

async function runRolldownWithMalformedInventory({
  outputRoot,
}: {
  outputRoot: string
}) {
  await fs.mkdir(path.join(outputRoot, 'bin'), { recursive: true })
  await fs.writeFile(path.join(outputRoot, 'bin/synp.js'), 'worker')
  await fs.writeFile(
    path.join(outputRoot, 'THIRD-PARTY-NOTICES.json'),
    '{invalid json',
  )
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })),
  )
})

describe('stageSynp', () => {
  it('bundles the installed worker with the default Rolldown command', async () => {
    const { stageRoot } = await createFixture()
    const metadata: { version: string } = JSON.parse(
      await fs.readFile('node_modules/synp/package.json', 'utf8'),
    )
    const result = await stageSynp(stageRoot, metadata.version)
    expect(result.packageName).toBe('synp')
    expect(result.noticePackageCount).toBeGreaterThan(0)
    const worker = await fs.stat(path.join(stageRoot, 'tools/synp/bin/synp.js'))
    expect(worker.size).toBeGreaterThan(0)
  }, 30_000)

  it('stages the worker, license metadata, and sorted notice documents', async () => {
    const fixture = await createFixture()
    const runRolldown = runRolldownWithInventory([
      {
        licenseFiles: [{ path: 'z/LICENSE', sha256: 'z'.repeat(64) }],
        noticeFiles: [{ path: 'a/NOTICE', sha256: 'a'.repeat(64) }],
      },
      { licenseFiles: [{ path: 'ignored/LICENSE' }] },
    ])

    const result = await stageSynp(fixture.stageRoot, '1.1.0', {
      ...fixture,
      runRolldown,
    })

    expect(result).toMatchObject({
      packageName: 'synp',
      version: '1.1.0',
      license: 'MIT',
      fileCount: 4,
      noticePackageCount: 2,
      obligationCount: 1,
      noticeDocuments: [
        { path: 'a/NOTICE', sha256: 'a'.repeat(64) },
        { path: 'z/LICENSE', sha256: 'z'.repeat(64) },
      ],
    })
    expect(result.integrity).toMatch(/^[a-f0-9]{64}$/)
    expect(result.noticeInventorySha256).toBe(
      createHash('sha256')
        .update(
          await fs.readFile(
            path.join(fixture.stageRoot, 'tools/synp/THIRD-PARTY-NOTICES.json'),
          ),
        )
        .digest('hex'),
    )
    await expect(
      fs.readFile(path.join(fixture.stageRoot, 'tools/synp/LICENSE'), 'utf8'),
    ).resolves.toBe('Synp license')
    await expect(
      fs.readFile(
        path.join(fixture.stageRoot, 'tools/synp/package.json'),
        'utf8',
      ),
    ).resolves.toContain('"main": "bin/synp.js"')
  })

  it('rejects installed package metadata that differs from the pinned version', async () => {
    const fixture = await createFixture()
    await fs.writeFile(
      path.join(fixture.packageRoot, 'package.json'),
      JSON.stringify({ name: 'other', version: '1.0.0', license: 'MIT' }),
    )

    await expect(
      stageSynp(fixture.stageRoot, '1.1.0', {
        ...fixture,
        runRolldown: runRolldownWithInventory(),
      }),
    ).rejects.toThrow('Installed Synp metadata does not match synp@1.1.0')
  })

  it('rejects a bundle that omits the worker entrypoint', async () => {
    const fixture = await createFixture()

    await expect(
      stageSynp(fixture.stageRoot, '1.1.0', {
        ...fixture,
        runRolldown: async () => {},
      }),
    ).rejects.toThrow(
      'Rolldown did not produce the embedded Synp Worker entrypoint',
    )
  })

  it('rejects unsupported filesystem entries in the staged bundle', async () => {
    const fixture = await createFixture()
    await expect(
      stageSynp(fixture.stageRoot, '1.1.0', {
        ...fixture,
        runRolldown: runRolldownWithSymlink,
      }),
    ).rejects.toThrow('Unsupported Synp payload entry')
  })

  it('rejects a malformed third-party notice inventory', async () => {
    const fixture = await createFixture()
    await expect(
      stageSynp(fixture.stageRoot, '1.1.0', {
        ...fixture,
        runRolldown: runRolldownWithMalformedInventory,
      }),
    ).rejects.toThrow(SyntaxError)
  })
})

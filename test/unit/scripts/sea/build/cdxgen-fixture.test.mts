import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  CDXGEN_FIXTURE_OUTPUT,
  assertCdxgenFixtureOutput,
  writeCdxgenFixture,
} from '../../../../../scripts/sea/build/cdxgen-fixture.mts'

describe('cdxgen smoke fixtures', () => {
  const directories: string[] = []

  afterEach(async () => {
    await Promise.all(
      directories
        .splice(0)
        .map(directory => fs.rm(directory, { recursive: true, force: true })),
    )
  })

  async function createDirectory() {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'cdxgen-fixture-'),
    )
    directories.push(directory)
    return directory
  }

  it('writes an npm project and lockfile for the pinned fixture dependency', async () => {
    const cwd = await createDirectory()

    await writeCdxgenFixture(cwd, 'npm')

    const project = JSON.parse(
      await fs.readFile(path.join(cwd, 'package.json'), 'utf8'),
    )
    const lock = JSON.parse(
      await fs.readFile(path.join(cwd, 'package-lock.json'), 'utf8'),
    )
    expect(project.dependencies['is-number']).toBe('7.0.0')
    expect(lock.packages['node_modules/is-number']).toMatchObject({
      version: '7.0.0',
      resolved: expect.stringContaining('is-number-7.0.0.tgz'),
    })
  })

  it('writes an installed dependency and yarn v1 lockfile', async () => {
    const cwd = await createDirectory()

    await writeCdxgenFixture(cwd, 'yarn')

    await expect(
      fs.readFile(
        path.join(cwd, 'node_modules/is-number/package.json'),
        'utf8',
      ),
    ).resolves.toContain('"version":"7.0.0"')
    await expect(
      fs.readFile(path.join(cwd, 'yarn.lock'), 'utf8'),
    ).resolves.toContain('# yarn lockfile v1')
  })

  it('accepts an SBOM with the pinned component and rejects missing or invalid output', async () => {
    const cwd = await createDirectory()
    const outputPath = path.join(cwd, CDXGEN_FIXTURE_OUTPUT)
    await fs.writeFile(
      outputPath,
      JSON.stringify({
        bomFormat: 'CycloneDX',
        components: [{ name: 'is-number', version: '7.0.0' }],
      }),
    )

    await expect(assertCdxgenFixtureOutput(cwd, 'npm')).resolves.toBeUndefined()
    await fs.writeFile(outputPath, JSON.stringify({ bomFormat: 'other' }))
    await expect(assertCdxgenFixtureOutput(cwd, 'npm')).rejects.toThrow(
      assert.AssertionError,
    )
    await fs.writeFile(outputPath, '{')
    await expect(assertCdxgenFixtureOutput(cwd, 'npm')).rejects.toThrow(
      SyntaxError,
    )
  })

  it('requires the yarn run to clean generated and temporary lockfiles', async () => {
    const cwd = await createDirectory()
    await fs.writeFile(
      path.join(cwd, CDXGEN_FIXTURE_OUTPUT),
      JSON.stringify({
        bomFormat: 'CycloneDX',
        components: [{ name: 'is-number', version: '7.0.0' }],
      }),
    )

    await fs.writeFile(path.join(cwd, 'package-lock.json'), '{}')
    await expect(assertCdxgenFixtureOutput(cwd, 'yarn')).rejects.toThrow(
      /generated lockfile/,
    )
    await fs.rm(path.join(cwd, 'package-lock.json'))
    await fs.writeFile(path.join(cwd, '.socket-cdxgen-lock-leftover'), '')
    await expect(assertCdxgenFixtureOutput(cwd, 'yarn')).rejects.toThrow(
      /temporary lockfile/,
    )
    await fs.rm(path.join(cwd, '.socket-cdxgen-lock-leftover'))
    await expect(
      assertCdxgenFixtureOutput(cwd, 'yarn'),
    ).resolves.toBeUndefined()
  })
})

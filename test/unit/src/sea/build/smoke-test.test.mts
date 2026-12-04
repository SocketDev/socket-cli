import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const { assertCdxgenFixtureOutput, execFile, run, writeCdxgenFixture } =
  vi.hoisted(() => ({
    execFile: vi.fn(),
    run: vi.fn(),
    writeCdxgenFixture: vi.fn(),
    assertCdxgenFixtureOutput: vi.fn(),
  }))

vi.mock('node:child_process', () => ({ execFile }))
vi.mock('node:util', async importOriginal => ({
  ...(await importOriginal<typeof import('node:util')>()),
  promisify: () => run,
}))
vi.mock('../../../../../src/sea/build/cdxgen-fixture.mts', () => ({
  writeCdxgenFixture,
  assertCdxgenFixtureOutput,
}))

import { smokeTestSea } from '../../../../../src/sea/build/smoke-test.mts'

import type { SeaCapabilities } from '../../../../../src/sea/capabilities.mts'

const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  execFile.mockReset()
  writeCdxgenFixture.mockReset()
  assertCdxgenFixtureOutput.mockReset()
  run.mockReset()
  await Promise.all(
    directories
      .splice(0)
      .map(directory => fs.rm(directory, { recursive: true, force: true })),
  )
})

async function makeParentDirectory(): Promise<string> {
  const parent = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-sea-smoke-test-'),
  )
  directories.push(parent)
  return parent
}

function setSuccessfulCommandOutput(): void {
  run.mockImplementation(
    async (_executable: string, args: string[], options: { cwd: string }) => {
      if (args[0] === '--help') {
        return { stdout: '$ socket <command>' }
      }
      if (args[0] === '--version') {
        return { stdout: '2.1.0\n' }
      }
      if (args[0] === 'patch') {
        return { stdout: 'socket-patch 3.4.5\n' }
      }
      if (args[0] === 'sea') {
        await fs.writeFile(
          path.join(options.cwd, 'tmp', 'unrelated-file'),
          'unrelated temporary data',
        )
        return { stdout: 'VFS smoke test passed\n' }
      }
      return { stdout: '' }
    },
  )
}

describe('SEA executable smoke test', () => {
  it('checks CLI versions, VFS cleanup, and npm and Yarn cdxgen fixtures', async () => {
    const parent = await makeParentDirectory()
    const cwd = path.join(parent, 'smoke')
    setSuccessfulCommandOutput()
    const capabilities = {
      available: [
        'socket-patch',
        'manifest-cdxgen-npm-lock-v3',
        'manifest-cdxgen-yarn-classic',
      ],
    } as SeaCapabilities

    await expect(
      smokeTestSea('/sea/socket', cwd, '2.1.0', '3.4.5', capabilities),
    ).resolves.toBeUndefined()

    expect(run.mock.calls.map(([, args]) => args)).toEqual([
      ['--help'],
      ['--version'],
      ['patch', '--version'],
      ['sea', 'smoke-test'],
      ['manifest', 'cdxgen', '--type', 'npm'],
      ['manifest', 'cdxgen', '--type', 'npm'],
    ])
    expect(writeCdxgenFixture.mock.calls).toEqual([
      [path.join(cwd, 'npm'), 'npm'],
      [path.join(cwd, 'yarn'), 'yarn'],
    ])
    expect(assertCdxgenFixtureOutput.mock.calls).toEqual([
      [path.join(cwd, 'npm'), 'npm'],
      [path.join(cwd, 'yarn'), 'yarn'],
    ])
  })

  it('does not invoke socket-patch when that payload is not available', async () => {
    const parent = await makeParentDirectory()
    setSuccessfulCommandOutput()
    const capabilities = {
      available: [
        'manifest-cdxgen-npm-lock-v3',
        'manifest-cdxgen-yarn-classic',
      ],
    } as SeaCapabilities

    await smokeTestSea(
      '/sea/socket',
      path.join(parent, 'smoke'),
      '2.1.0',
      '3.4.5',
      capabilities,
    )

    expect(run).not.toHaveBeenCalledWith(
      '/sea/socket',
      ['patch', '--version'],
      expect.anything(),
    )
  })

  it('fails with the missing capability name before creating that cdxgen fixture', async () => {
    const parent = await makeParentDirectory()
    setSuccessfulCommandOutput()
    const capabilities = {
      available: ['manifest-cdxgen-npm-lock-v3'],
    } as SeaCapabilities

    await expect(
      smokeTestSea(
        '/sea/socket',
        path.join(parent, 'smoke'),
        '2.1.0',
        '3.4.5',
        capabilities,
      ),
    ).rejects.toThrow('Missing manifest-cdxgen-yarn-classic')

    expect(writeCdxgenFixture).toHaveBeenCalledTimes(1)
    expect(writeCdxgenFixture).toHaveBeenCalledWith(
      path.join(parent, 'smoke', 'npm'),
      'npm',
    )
  })
})

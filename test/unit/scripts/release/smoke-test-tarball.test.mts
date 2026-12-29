import { execFileSync } from 'node:child_process'
import { promises as fs, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { create } from 'tar'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { packageTarballPath } from '../../../../src/paths/package-contents.mts'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
vi.mock('node:fs', async importOriginal => ({
  promises: (await importOriginal<typeof import('node:fs')>()).promises,
  mkdtempSync: vi.fn(),
  readFileSync: vi.fn(),
  rmSync: vi.fn(),
  writeFileSync: vi.fn(),
}))

const smokeTest = () =>
  import('../../../../.github/scripts/smoke-test-tarball.mts')

describe('installed package smoke test', () => {
  const version = '2.1.0-rc.0'
  const target = 'win32-arm64'
  const stableVersion = '1.25.1'
  let runnerTemp: string
  let consumer: string

  beforeAll(async () => {
    runnerTemp = await fs.mkdtemp(path.join(os.tmpdir(), 'release-smoke-'))
    consumer = path.join(runnerTemp, 'socket-consumer-fixture')
    await Promise.all(
      (
        [
          ['launcher', 'socket', version],
          ['platform', `@socketsecurity/socket-cli-${target}`, version],
          ['dist', 'socket', stableVersion],
        ] as const
      ).map(async ([directory, name, fixtureVersion]) => {
        const cwd = path.join(runnerTemp, directory)
        await fs.mkdir(path.join(cwd, 'package'), { recursive: true })
        await fs.writeFile(
          path.join(cwd, 'package/package.json'),
          JSON.stringify({ name, version: fixtureVersion }),
        )
        const file = packageTarballPath(cwd, name, fixtureVersion)
        await create({ cwd, file, gzip: true }, ['package/package.json'])
      }),
    )
  })

  afterAll(async () => {
    if (runnerTemp) {
      await fs.rm(runnerTemp, { recursive: true, force: true })
    }
  })

  beforeEach(() => {
    vi.resetModules()
    vi.resetAllMocks()
    vi.stubEnv('RUNNER_TEMP', runnerTemp)
    vi.stubEnv('PKG', 'socket')
    vi.stubEnv('VERSION', version)
    vi.stubEnv('TARGET', target)
    vi.mocked(mkdtempSync).mockReturnValue(consumer)
    vi.mocked(readFileSync).mockReturnValue(
      JSON.stringify({
        name: 'socket',
        version,
        bin: { socket: 'socket.cjs' },
      }),
    )
    vi.mocked(execFileSync).mockReturnValue(version + '\n')
  })

  afterEach(() => vi.unstubAllEnvs())

  describe('stable README badges', () => {
    const base = `https://raw.githubusercontent.com/SocketDev/socket-cli/v${stableVersion}/assets/`
    const bins = {
      socket: 'bin/cli.js',
      'socket-npm': 'bin/npm-cli.js',
      'socket-npx': 'bin/npx-cli.js',
      'socket-pnpm': 'bin/pnpm-cli.js',
      'socket-yarn': 'bin/yarn-cli.js',
    }
    const readme = [
      `<img src="${base}coverage.svg?v=abc" alt="Coverage">`,
      `![X](${base}badge-follow-x.svg)`,
      `![Bluesky](${base}badge-follow-bluesky.svg)`,
    ].join('\n')

    beforeEach(() => {
      vi.stubEnv('TARGET', undefined)
      vi.stubEnv('VERSION', stableVersion)
      vi.mocked(readFileSync)
        .mockReturnValueOnce(
          JSON.stringify({
            name: 'socket',
            version: stableVersion,
            bin: bins,
          }),
        )
        .mockReturnValue(readme)
      vi.mocked(execFileSync).mockReturnValue(stableVersion + '\n')
    })

    it('accepts all three badges when they use the release tag', async () => {
      await smokeTest()

      expect(readFileSync).toHaveBeenCalledWith(
        path.join(consumer, 'node_modules', 'socket', 'README.md'),
        'utf8',
      )
    })

    it('fails if the installed package is missing a wrapper', async () => {
      const { 'socket-yarn': _yarn, ...binsWithoutYarn } = bins
      vi.mocked(readFileSync)
        .mockReset()
        .mockReturnValueOnce(
          JSON.stringify({
            name: 'socket',
            version: stableVersion,
            bin: binsWithoutYarn,
          }),
        )

      await expect(smokeTest()).rejects.toThrow('Tarball CLI bin map mismatch')
      expect(rmSync).toHaveBeenCalledOnce()
    })

    it.each(['coverage.svg', 'badge-follow-x.svg', 'badge-follow-bluesky.svg'])(
      'fails if %s still points at the placeholder tag',
      async badge => {
        vi.mocked(readFileSync).mockReturnValue(
          readme.replace(
            base + badge,
            base.replace(stableVersion, '0.0.0') + badge,
          ),
        )

        await expect(smokeTest()).rejects.toThrow(
          `socket@${stableVersion} README is missing badge URL ${base}${badge}`,
        )
      },
    )
  })

  it('asks Node to retry transient permission errors when removing the consumer', async () => {
    await smokeTest()

    expect(execFileSync).toHaveBeenCalledTimes(3)
    expect(rmSync).toHaveBeenCalledExactlyOnceWith(
      consumer,
      expect.objectContaining({
        recursive: true,
        force: true,
        maxRetries: expect.any(Number),
      }),
    )
    const retries = vi.mocked(rmSync).mock.calls[0]![1]?.maxRetries
    expect(retries).toBeGreaterThan(0)
    expect(retries).toBeLessThanOrEqual(10)
  })

  it('requires release metadata before creating a test consumer', async () => {
    vi.stubEnv('PKG', undefined)
    await expect(smokeTest()).rejects.toThrow(
      'PKG, VERSION, and RUNNER_TEMP are required.',
    )
    expect(mkdtempSync).not.toHaveBeenCalled()
  })

  it('cleans up if the installed package has no main executable', async () => {
    vi.mocked(readFileSync).mockReturnValue(
      JSON.stringify({ name: 'socket', version, bin: {} }),
    )
    await expect(smokeTest()).rejects.toThrow('lacks its main executable')
    expect(rmSync).toHaveBeenCalledOnce()
  })

  it('cleans up if the installed main executable reports the wrong version', async () => {
    vi.mocked(execFileSync).mockReturnValue('0.0.0\n')
    await expect(smokeTest()).rejects.toThrow(
      `socket reported 0.0.0; expected ${version}.`,
    )
    expect(rmSync).toHaveBeenCalledOnce()
  })

  it('cleans up even when the installed CLI fails and preserves the original failure', async () => {
    const failure = new Error('installed CLI failed to start')
    vi.mocked(execFileSync)
      .mockReturnValueOnce('')
      .mockImplementationOnce(() => {
        throw failure
      })

    await expect(smokeTest()).rejects.toBe(failure)
    expect(rmSync).toHaveBeenCalledExactlyOnceWith(
      consumer,
      expect.objectContaining({ recursive: true, force: true }),
    )
  })
})

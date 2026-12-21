import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mockExistsSync,
  mockFindUp,
  mockLockName,
  mockLockSource,
  mockParseBunLockb,
  mockPkgJson,
  mockReadFileBinary,
  mockReadFileUtf8,
  mockReadPackageJson,
  mockSpawn,
  mockVersionOutput,
  mockWhichBin,
} = vi.hoisted(() => ({
  mockExistsSync: vi.fn((file: unknown) =>
    String(file).replaceAll('\\', '/').endsWith('/package.json'),
  ),
  mockFindUp: vi.fn(),
  mockReadFileBinary: vi.fn(),
  mockReadFileUtf8: vi.fn(),
  mockParseBunLockb: vi.fn(),
  mockReadPackageJson: vi.fn(),
  mockSpawn: vi.fn(),
  mockWhichBin: vi.fn(),
  mockPkgJson: { value: {} as Record<string, unknown> },
  mockLockName: { value: 'package-lock.json' as string | undefined },
  mockLockSource: { value: 'lock contents' },
  mockVersionOutput: { value: '10.8.2' },
}))

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, existsSync: mockExistsSync }
})
vi.mock('../../../../src/utils/bin.mts', () => ({
  resolveBinPathSync: (bin: string) => bin,
  whichBin: mockWhichBin,
}))
vi.mock('../../../../src/utils/cmd.mts', () => ({
  cmdPrefixMessage: (_cmd: string, message: string) => message,
}))
vi.mock('../../../../src/utils/debug.mts', () => ({
  debugDir: vi.fn(),
  debugFn: vi.fn(),
}))
vi.mock('../../../../src/utils/fs.mts', () => ({
  findUp: mockFindUp,
  readFileBinary: mockReadFileBinary,
  readFileUtf8: mockReadFileUtf8,
}))
vi.mock('../../../../src/utils/packages.mts', () => ({
  readPackageJson: mockReadPackageJson,
}))
vi.mock('../../../../src/utils/spawn.mts', () => ({ spawn: mockSpawn }))
vi.mock('@socketregistry/hyrious__bun.lockb/index.cjs', () => ({
  parse: mockParseBunLockb,
}))

import {
  detectAndValidatePackageEnvironment,
  detectPackageEnvironment,
} from '../../../../src/utils/package-environment.mts'

import type { Logger } from '../../../../src/utils/logger.mts'

function setProject({
  lock = 'package-lock.json',
  lockSource = 'lock contents',
  packageJson = {},
  version = '10.8.2',
}: {
  lock?: string | null
  lockSource?: string | undefined
  packageJson?: Record<string, unknown>
  version?: string
} = {}): void {
  mockLockName.value = lock === null ? undefined : lock
  mockLockSource.value = lockSource
  mockPkgJson.value = packageJson
  mockVersionOutput.value = version
}

function normalizeTestPath(value: unknown): string | undefined {
  return typeof value === 'string'
    ? value.replaceAll('\\', '/').replace(/^[A-Za-z]:/u, '')
    : undefined
}

beforeEach(() => {
  vi.clearAllMocks()
  setProject()
  mockFindUp.mockImplementation(
    async (names: string[] | string, { cwd }: { cwd: string }) => {
      if (Array.isArray(names)) {
        return mockLockName.value
          ? path.join(cwd, mockLockName.value)
          : undefined
      }
      return path.join(cwd, names)
    },
  )
  mockReadPackageJson.mockImplementation(async (cwd: string) => ({
    path: path.join(cwd, 'package.json'),
    content: mockPkgJson.value,
  }))
  mockReadFileUtf8.mockImplementation(async () => mockLockSource.value)
  mockReadFileBinary.mockResolvedValue(Buffer.from('binary lock'))
  mockParseBunLockb.mockReturnValue('parsed bun lock')
  mockWhichBin.mockImplementation(async (name: string) => `/bin/${name}`)
  mockSpawn.mockImplementation(async () => ({
    stdout: mockVersionOutput.value,
  }))
})

describe('package environment detection', () => {
  it('uses packageManager metadata, reads its lockfile, and validates supported versions', async () => {
    setProject({
      packageJson: {
        packageManager: 'npm@10.8.2',
        engines: { npm: '>=10', node: '>=20' },
        browserslist: ['node 20', 'node 22'],
      },
    })

    const details = await detectPackageEnvironment({ cwd: '/project' })

    expect(details).toMatchObject({
      agent: 'npm',
      agentExecPath: '/bin/npm',
      agentSupported: true,
      lockName: 'package-lock.json',
      lockSrc: 'lock contents',
      pkgRequirements: { agent: '>=10', node: '>=20' },
      pkgSupports: { agent: true, node: true },
    })
    expect(normalizeTestPath(details.pkgPath)).toBe('/project')
    expect(normalizeTestPath(mockReadFileUtf8.mock.calls[0]?.[0])).toBe(
      '/project/package-lock.json',
    )
  })

  it('prefers npm-shrinkwrap over package-lock when both lockfiles are found', async () => {
    setProject({ lock: 'npm-shrinkwrap.json' })

    const details = await detectPackageEnvironment({ cwd: '/workspace' })

    expect(details.agent).toBe('npm')
    expect(details.lockName).toBe('npm-shrinkwrap.json')
    expect(mockFindUp.mock.calls[0]?.[0]).toContain('npm-shrinkwrap.json')
  })

  it('classifies a Yarn lockfile as Berry when the installed Yarn is version four', async () => {
    setProject({ lock: 'yarn.lock', version: '4.5.1' })

    const details = await detectPackageEnvironment({ cwd: '/yarn-workspace' })

    expect(details.agent).toBe('yarn/berry')
    expect(details.lockName).toBe('yarn.lock')
    expect(details.lockSrc).toBe('lock contents')
    expect(mockWhichBin).toHaveBeenCalledWith('yarn', { nothrow: true })
    expect(normalizeTestPath(mockReadFileUtf8.mock.calls[0]?.[0])).toBe(
      '/yarn-workspace/yarn.lock',
    )
  })

  it('reads a pnpm workspace lockfile with the detected pnpm executable', async () => {
    setProject({ lock: 'pnpm-lock.yaml', version: '9.12.0' })

    const details = await detectPackageEnvironment({ cwd: '/pnpm-workspace' })

    expect(details.agent).toBe('pnpm')
    expect(details.lockName).toBe('pnpm-lock.yaml')
    expect(details.lockSrc).toBe('lock contents')
    expect(mockWhichBin).toHaveBeenCalledWith('pnpm', { nothrow: true })
    expect(normalizeTestPath(mockReadFileUtf8.mock.calls[0]?.[0])).toBe(
      '/pnpm-workspace/pnpm-lock.yaml',
    )
  })

  it('defaults to npm and reports an unrecognized packageManager value', async () => {
    setProject({
      lock: null,
      packageJson: { packageManager: 'unknown-tool@1.0.0' },
    })
    const onUnknown = vi.fn()

    const details = await detectPackageEnvironment({
      cwd: '/workspace',
      onUnknown,
    })

    expect(details.agent).toBe('npm')
    expect(onUnknown).toHaveBeenCalledWith('unknown-tool@1.0.0')
  })

  it('returns partial details when no package manifest is available', async () => {
    setProject({ lock: undefined })
    mockFindUp.mockImplementation(async () => undefined)
    mockReadPackageJson.mockResolvedValue(undefined)

    const details = await detectPackageEnvironment({ cwd: '/empty' })

    expect(details.agent).toBe('npm')
    expect(details.pkgPath).toBeUndefined()
    expect(details.lockSrc).toBeUndefined()
  })

  it('uses the project package manifest beside npm hidden lockfiles', async () => {
    const hiddenLock = '/workspace/node_modules/.package-lock.json'
    mockFindUp.mockImplementation(async (names: string[] | string) =>
      Array.isArray(names) ? hiddenLock : '/workspace/package.json',
    )
    setProject({
      packageJson: {
        packageManager: 'pnpm@9.12.0',
        engines: { pnpm: '>=9' },
      },
      version: '9.12.0',
    })

    const details = await detectPackageEnvironment({ cwd: '/workspace/app' })

    expect(details).toMatchObject({
      agent: 'pnpm',
      lockName: '.package-lock.json',
      lockPath: hiddenLock,
      pkgRequirements: { agent: '>=9' },
    })
    expect(normalizeTestPath(details.pkgPath)).toBe('/workspace')
    expect(mockReadFileUtf8).toHaveBeenCalledWith(hiddenLock)
  })

  it('falls back to the discovered lockfile when packageManager metadata has no version', async () => {
    setProject({
      lock: 'pnpm-lock.yaml',
      packageJson: { packageManager: 'pnpm@' },
      version: '9.12.0',
    })

    const details = await detectPackageEnvironment({ cwd: '/workspace' })

    expect(details.agent).toBe('pnpm')
    expect(details.lockName).toBe('pnpm-lock.yaml')
  })

  it('parses bun.lockb bytes from a Latin-1 reader response', async () => {
    const latin1LockBytes = Buffer.from([0x62, 0x75, 0x6e, 0xff]).toString(
      'latin1',
    )
    setProject({
      lock: 'bun.lockb',
      packageJson: { packageManager: 'bun@1.2.0' },
      version: '1.2.0',
    })
    mockReadFileBinary.mockResolvedValue(latin1LockBytes)

    const details = await detectPackageEnvironment({ cwd: '/bun-project' })

    expect(details.agent).toBe('bun')
    expect(details.lockSrc).toBe('parsed bun lock')
    expect(mockParseBunLockb).toHaveBeenCalledWith(
      Buffer.from([0x62, 0x75, 0x6e, 0xff]),
    )
    expect(mockSpawn).toHaveBeenCalledTimes(1)
    expect(mockSpawn).toHaveBeenCalledWith('/bin/bun', ['--version'], {
      cwd: '/bun-project',
      shell: process.platform === 'win32',
    })
  })

  it('prints bun.lockb through Bun when parsing fails or the binary read is unavailable', async () => {
    setProject({
      lock: 'bun.lockb',
      packageJson: { packageManager: 'bun@1.2.0' },
      version: '1.2.0',
    })
    mockParseBunLockb.mockImplementation(() => {
      throw new Error('unsupported bun lock version')
    })
    mockSpawn.mockResolvedValue({ stdout: 'bun lock text' })

    const details = await detectPackageEnvironment({ cwd: '/bun-project' })

    expect(details.lockSrc).toBe('bun lock text')
    expect(mockSpawn).toHaveBeenCalledWith(
      '/bin/bun',
      [path.join('/bun-project', 'bun.lockb')],
      { cwd: '/bun-project', shell: process.platform === 'win32' },
    )
  })

  it('prints a Bun lockfile when the binary reader returns an unsupported value', async () => {
    setProject({
      lock: 'bun.lockb',
      packageJson: { packageManager: 'bun@1.2.0' },
      version: '1.2.0',
    })
    mockReadFileBinary.mockResolvedValue({ unsupported: true })
    mockSpawn.mockResolvedValue({ stdout: 'bun lock text' })

    const details = await detectPackageEnvironment({ cwd: '/bun-project' })

    expect(details.lockSrc).toBe('bun lock text')
    expect(mockSpawn).toHaveBeenCalledWith(
      '/bin/bun',
      [path.join('/bun-project', 'bun.lockb')],
      { cwd: '/bun-project', shell: process.platform === 'win32' },
    )
  })

  it('returns no lock contents for a package lock unsupported by Bun', async () => {
    setProject({
      lock: 'package-lock.json',
      packageJson: { packageManager: 'bun@1.2.0' },
      version: '1.2.0',
    })

    const details = await detectPackageEnvironment({ cwd: '/bun-project' })

    expect(details.agent).toBe('bun')
    expect(details.lockName).toBe('package-lock.json')
    expect(details.lockSrc).toBeUndefined()
    expect(mockReadFileUtf8).not.toHaveBeenCalled()
    expect(mockSpawn).not.toHaveBeenCalledWith(
      '/bin/bun',
      ['/bun-project/package-lock.json'],
      expect.anything(),
    )
  })

  it('continues environment detection when the lockfile reader fails', async () => {
    setProject({ lock: 'package-lock.json' })
    mockReadFileUtf8.mockRejectedValue(new Error('cannot read lockfile'))

    const details = await detectPackageEnvironment({ cwd: '/unreadable-lock' })

    expect(details.agent).toBe('npm')
    expect(details.lockName).toBe('package-lock.json')
    expect(details.lockSrc).toBeUndefined()
  })

  it('classifies an unsupported package manager version before lockfile validation', async () => {
    setProject({
      packageJson: { packageManager: 'npm@1.0.0' },
      version: '1.0.0',
    })

    await expect(
      detectAndValidatePackageEnvironment('/old-project', {
        cmdName: 'install',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Version mismatch',
      cause: expect.stringContaining('Requires npm >='),
    })
  })

  it('reports the required Node version when the installed runtime is too old', async () => {
    const version = Object.getOwnPropertyDescriptor(process, 'version')!
    Object.defineProperty(process, 'version', { ...version, value: 'v12.0.0' })
    try {
      await expect(
        detectAndValidatePackageEnvironment('/old-node'),
      ).resolves.toMatchObject({
        ok: false,
        message: 'Version mismatch',
        cause: expect.stringMatching(
          /Requires Node >=.+Current version: 12.0.0/,
        ),
      })
    } finally {
      Object.defineProperty(process, 'version', version)
    }
  })

  it.each(['npm', 'node'])(
    'reports a project engine mismatch for %s',
    async engine => {
      setProject({ packageJson: { engines: { [engine]: '>=999' } } })
      await expect(
        detectAndValidatePackageEnvironment('/project'),
      ).resolves.toMatchObject({
        ok: false,
        cause: expect.stringContaining('requires >=999'),
      })
    },
  )

  it('reports a missing manifest before the resulting missing lockfile', async () => {
    mockExistsSync.mockReturnValueOnce(false)
    await expect(
      detectAndValidatePackageEnvironment('/project'),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Missing package.json',
    })
  })

  it('reports when the lockfile cannot be found', async () => {
    setProject({ lock: null })

    await expect(
      detectAndValidatePackageEnvironment('/without-lockfile', {
        cmdName: 'install',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Missing lockfile',
      cause: 'No lockfile found',
    })
  })

  it('rejects production-only installs for Bun projects', async () => {
    setProject({
      lock: 'bun.lock',
      packageJson: { packageManager: 'bun@1.2.0' },
      version: '1.2.0',
    })

    await expect(
      detectAndValidatePackageEnvironment('/bun-project', { prod: true }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Bad input',
      cause: expect.stringContaining('--prod not supported for bun'),
    })
  })

  it('rejects production-only installs for Yarn Berry projects', async () => {
    setProject({
      lock: 'yarn.lock',
      packageJson: { packageManager: 'yarn@4.5.1' },
      version: '4.5.1',
    })

    await expect(
      detectAndValidatePackageEnvironment('/yarn-project', { prod: true }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Bad input',
      cause: expect.stringContaining('--prod not supported for yarn/berry'),
    })
  })

  it('reports an empty lockfile after the environment and engines pass', async () => {
    setProject({ lockSource: '  \n  ' })

    await expect(
      detectAndValidatePackageEnvironment('/empty-lock'),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Empty lockfile',
      cause: expect.stringContaining('package-lock.json is empty'),
    })
  })

  it('uses the declared package manager engine minimum for compatibility', async () => {
    setProject({
      packageJson: { engines: { npm: '>=8' } },
      version: '10.8.2',
    })

    await expect(
      detectPackageEnvironment({ cwd: '/older-npm-required' }),
    ).resolves.toMatchObject({
      pkgRequirements: { agent: '>=8' },
      pkgSupports: { agent: true },
    })
  })

  it('uses the declared Node engine minimum for compatibility', async () => {
    setProject({
      packageJson: {
        engines: { node: '>=14' },
        browserslist: ['node 12', 'node 20'],
      },
    })

    await expect(
      detectPackageEnvironment({ cwd: '/older-node-required' }),
    ).resolves.toMatchObject({
      pkgRequirements: { node: '>=14' },
      pkgSupports: { node: true },
    })
  })

  it('warns and returns details when a valid lockfile is found in a parent directory', async () => {
    const logger = { warn: vi.fn() } as unknown as Logger
    mockFindUp.mockImplementation(
      async (names: string[] | string, { cwd }: { cwd: string }) =>
        Array.isArray(names)
          ? path.join(path.dirname(cwd), 'package-lock.json')
          : path.join(path.dirname(cwd), 'package.json'),
    )

    const result = await detectAndValidatePackageEnvironment('/workspace/app', {
      logger,
    })

    expect(result.ok).toBe(true)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Package package-lock.json found at'),
    )
  })

  it('reports an unsupported package-manager runtime when version execution fails', async () => {
    mockSpawn.mockRejectedValue(new Error('npm could not start'))

    await expect(
      detectAndValidatePackageEnvironment('/unavailable-npm', {
        cmdName: 'install',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Version mismatch',
      cause: expect.stringContaining('Current version: unknown'),
    })
  })
})

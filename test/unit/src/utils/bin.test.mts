import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  resolveBinPathSync,
  whichBin,
  whichBinSync,
} from '../../../../src/utils/bin.mts'

const mockWhichSync = vi.hoisted(() => vi.fn())
const mockWhich = vi.hoisted(() => vi.fn())
const mockReadFileSync = vi.hoisted(() =>
  vi.fn<typeof import('node:fs').readFileSync>(),
)
const mockReadSync = vi.hoisted(() =>
  vi.fn<typeof import('node:fs').readSync>(),
)

vi.mock('which', () => ({
  default: Object.assign(mockWhich, { sync: mockWhichSync }),
}))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync: mockReadFileSync.mockImplementation(fs.readFileSync),
    readSync: mockReadSync.mockImplementation(fs.readSync),
  }
})

const directories: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { force: true, recursive: true })
  }
  mockWhichSync.mockReset()
  mockWhich.mockReset()
  mockReadFileSync.mockClear()
  mockReadSync.mockClear()
})

function createShim(
  contents: string,
  name = 'pnpm.cmd',
): {
  shim: string
  entry: string
} {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bin-test-'))
  directories.push(directory)
  const shim = path.join(directory, name)
  const entry = path.join(directory, 'node_modules/pnpm/bin/pnpm.cjs')
  mkdirSync(path.dirname(entry), { recursive: true })
  writeFileSync(shim, contents)
  writeFileSync(entry, '')
  return { shim, entry }
}

function withPlatform<T>(platform: string, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  try {
    return run()
  } finally {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  }
}

describe('whichBinSync', () => {
  it('rejects a Windows batch shim containing binary data', () => {
    const { shim } = createShim('@echo off\0')
    expect(() => withPlatform('win32', () => resolveBinPathSync(shim))).toThrow(
      'not resolved',
    )
  })

  it('resolves quoted sibling-node Windows pnpm shims and skips broken candidates', () => {
    const broken = createShim('@echo off\r\nexit /b 1\r\n')
    const valid = createShim(
      String.raw`@"%~dp0\node.exe" "%~dp0\node_modules\pnpm\bin\pnpm.cjs" %*` +
        '\r\n',
    )
    mockWhichSync.mockReturnValue([broken.shim, valid.shim])

    const paths = withPlatform('win32', () =>
      whichBinSync('pnpm', { all: true, nothrow: true }),
    )

    expect(paths).toEqual([realpathSync.native(valid.entry)])
  }, 15_000)

  it('does not read an unrelated extensionless executable', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bun-test-'))
    directories.push(directory)
    const bunPath = path.join(directory, 'bun')
    writeFileSync(bunPath, Buffer.from([0, 255, 16, 128]))

    const resolved = withPlatform('linux', () => resolveBinPathSync(bunPath))

    expect(resolved).toBe(realpathSync.native(bunPath))
    expect(mockReadFileSync).not.toHaveBeenCalled()
    expect(mockReadSync).not.toHaveBeenCalled()
  })

  it('keeps a native Windows executable with an unsupported extension', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bin-test-'))
    directories.push(directory)
    const executable = path.join(directory, 'tool.exe')
    writeFileSync(executable, 'native executable')

    const resolved = withPlatform('win32', () => resolveBinPathSync(executable))

    expect(resolved).toBe(realpathSync.native(executable))
    expect(mockReadSync).not.toHaveBeenCalled()
  })

  it('keeps an extensionless Windows binary when it has no shim shebang', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bin-test-'))
    directories.push(directory)
    const executable = path.join(directory, 'pnpm')
    writeFileSync(executable, 'native executable')

    const resolved = withPlatform('win32', () => resolveBinPathSync(executable))

    expect(resolved).toBe(realpathSync.native(executable))
  })

  it('rejects a package-manager Windows shim with an unrecognized extension', () => {
    const { shim } = createShim('not a recognized shim', 'pnpm.ps1')

    expect(() => withPlatform('win32', () => resolveBinPathSync(shim))).toThrow(
      'not resolved',
    )
  })

  it('resolves the adjacent npm CLI entrypoint when the Windows shim exists', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bin-test-'))
    directories.push(directory)
    const shim = path.join(directory, 'npm.cmd')
    const entry = path.join(directory, 'node_modules/npm/bin/npm-cli.js')
    mkdirSync(path.dirname(entry), { recursive: true })
    writeFileSync(shim, '@echo off\r\n')
    writeFileSync(entry, '')

    const resolved = withPlatform('win32', () => resolveBinPathSync(shim))

    expect(resolved).toBe(realpathSync.native(entry))
  })

  it('resolves npm PowerShell shims from their relative CLI entrypoint', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bin-test-'))
    directories.push(directory)
    const shim = path.join(directory, 'npm.ps1')
    const entry = path.join(directory, 'node_modules/npm/bin/npm-cli.js')
    mkdirSync(path.dirname(entry), { recursive: true })
    writeFileSync(
      shim,
      '$NPM_CLI_JS="$PSScriptRoot/node_modules/npm/bin/npm-cli.js"',
    )
    writeFileSync(entry, '')

    const resolved = withPlatform('win32', () => resolveBinPathSync(shim))

    expect(resolved).toBe(realpathSync.native(entry))
  })

  it('reads only a small prefix of a standalone pnpm executable', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-pnpm-test-'))
    directories.push(directory)
    const pnpmPath = path.join(directory, 'pnpm')
    const binary = Buffer.alloc(256 * 1024)
    // ELF header followed by a string that would match a pnpm shim.
    binary.write('\u007fELF', 'ascii')
    binary.write('node "$basedir/node_modules/pnpm/bin/pnpm.cjs" "$@"', 64)
    writeFileSync(pnpmPath, binary)

    const resolved = withPlatform('linux', () => resolveBinPathSync(pnpmPath))

    expect(resolved).toBe(realpathSync.native(pnpmPath))
    expect(mockReadFileSync).not.toHaveBeenCalled()
    expect(mockReadSync).toHaveBeenCalledTimes(1)
    expect(mockReadSync.mock.results[0]?.value).toBeLessThanOrEqual(16 * 1024)
  })

  it('preserves Volta pnpm shim names for version dispatch', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-volta-test-'))
    directories.push(directory)
    const voltaHome = path.join(directory, 'volta')
    const shimDirectory = path.join(voltaHome, 'bin')
    mkdirSync(shimDirectory, { recursive: true })
    const shim = path.join(shimDirectory, 'pnpm')
    const launcher = path.join(directory, 'volta-shim')
    writeFileSync(launcher, '')
    symlinkSync(launcher, shim)
    vi.stubEnv('VOLTA_HOME', voltaHome)

    const resolved = withPlatform('linux', () => resolveBinPathSync(shim))

    expect(path.normalize(resolved)).toBe(shim)
  })

  it('resolves a pnpm shell shim to its Node entrypoint', () => {
    const { entry, shim } = createShim(
      '#!/bin/sh\nexec node "$basedir/node_modules/pnpm/bin/pnpm.cjs" "$@"\n',
      'pnpm',
    )
    const resolved = withPlatform('linux', () => resolveBinPathSync(shim))

    expect(resolved).toBe(realpathSync.native(entry))
  })

  it.each(['linux', 'win32'])(
    'resolves the setup-pnpm shell shim to the sibling package on %s',
    platform => {
      const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bin-test-'))
      directories.push(directory)
      const shim = path.join(directory, 'node_modules/.bin/pnpm')
      const entry = path.join(directory, 'node_modules/pnpm/bin/pnpm.cjs')
      mkdirSync(path.dirname(shim), { recursive: true })
      mkdirSync(path.dirname(entry), { recursive: true })
      writeFileSync(
        shim,
        '#!/bin/sh\nexec node "$basedir/pnpm/bin/pnpm.cjs" "$@"\n',
      )
      writeFileSync(entry, '')
      mockWhichSync.mockReturnValue(shim)

      const resolved = withPlatform(platform, () =>
        whichBinSync('pnpm', { nothrow: true }),
      )

      expect(resolved).toBe(realpathSync.native(entry))
    },
  )

  it('returns null when every candidate fails to resolve and nothrow is enabled', () => {
    mockWhichSync.mockReturnValue(['/missing/first', '/missing/second'])

    const result = withPlatform('linux', () =>
      whichBinSync('missing', { all: true, nothrow: true }),
    )

    expect(result).toBeNull()
  })

  it('throws the first candidate resolution error when no path resolves', () => {
    mockWhichSync.mockReturnValue(['/missing/first', '/missing/second'])

    expect(() =>
      withPlatform('linux', () => whichBinSync('missing', { all: true })),
    ).toThrow('ENOENT')
  })
})

describe('whichBin', () => {
  it('resolves an asynchronously discovered executable path', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'socket-bin-test-'))
    directories.push(directory)
    const executable = path.join(
      directory,
      process.platform === 'win32' ? 'node.exe' : 'node',
    )
    writeFileSync(executable, '')
    mockWhich.mockResolvedValue(executable)

    const result = await whichBin('node')

    expect(result).toBe(realpathSync.native(executable))
    expect(mockWhich).toHaveBeenCalledWith('node', {})
  })

  it('resolves all executable paths and skips invalid shims', async () => {
    const valid = createShim(
      '#!/bin/sh\\nexec node "$basedir/node_modules/pnpm/bin/pnpm.cjs" "$@"\\n',
      'pnpm',
    )
    mockWhich.mockResolvedValue(['/missing/pnpm', valid.shim])

    const result = await withPlatform('linux', () =>
      whichBin('pnpm', { all: true }),
    )

    expect(result).toEqual([realpathSync.native(valid.entry)])
  })

  it('returns null for an async lookup error when nothrow is enabled', async () => {
    mockWhich.mockRejectedValue(new Error('lookup failed'))

    await expect(whichBin('missing', { nothrow: true })).resolves.toBeNull()
  })

  it('propagates an async lookup error by default', async () => {
    const failure = new Error('lookup failed')
    mockWhich.mockRejectedValue(failure)

    await expect(whichBin('missing')).rejects.toBe(failure)
  })
})

it('resolves a generic Windows command shim and rejects its missing entrypoint', () => {
  const { entry, shim } = createShim(
    '"%dp0%\\node_modules/pnpm/bin/pnpm.cjs" %*\r\n',
    'tool.cmd',
  )
  withPlatform('win32', () => {
    expect(resolveBinPathSync(shim)).toBe(realpathSync.native(entry))
    rmSync(entry)
    expect(() => resolveBinPathSync(shim)).toThrow()
  })
})

it('rejects arbitrary PowerShell wrappers on Windows', () => {
  const { shim } = createShim('Write-Output "test"', 'tool.ps1')
  withPlatform('win32', () => expect(() => resolveBinPathSync(shim)).toThrow())
})

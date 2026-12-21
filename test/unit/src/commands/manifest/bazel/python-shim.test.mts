import { promises as fs, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockExecFileSync = vi.hoisted(() => vi.fn())
const mockFindBazelExecutable = vi.hoisted(() => vi.fn())
const mockIsSea = vi.hoisted(() => vi.fn())
const nativeProcess = globalThis.process

vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, symlinkSync: vi.fn(actual.symlinkSync) }
})

vi.mock('node:child_process', () => ({ execFileSync: mockExecFileSync }))
vi.mock('../../../../../../src/commands/manifest/bazel/process.mts', () => ({
  findBazelExecutable: mockFindBazelExecutable,
  prependBazelPath: (env: NodeJS.ProcessEnv, directory: string) => ({
    ...env,
    PATH: `${directory}${path.delimiter}${env['PATH'] ?? ''}`,
  }),
}))
vi.mock('../../../../../../src/sea/runtime.mts', () => ({ isSea: mockIsSea }))

import { provisionPythonShim } from '../../../../../../src/commands/manifest/bazel/python-shim.mts'

const cwd = '/workspace/project'

function setPlatform(platform: NodeJS.Platform): void {
  const simulatedProcess = Object.create(nativeProcess) as NodeJS.Process
  Object.defineProperty(simulatedProcess, 'platform', { value: platform })
  vi.stubGlobal('process', simulatedProcess)
}

describe('Bazel Python interpreter setup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setPlatform('linux')
    mockIsSea.mockReturnValue(false)
    mockFindBazelExecutable.mockResolvedValue(undefined)
    mockExecFileSync.mockReturnValue('3\n')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('uses Python 3 already available as python without creating aliases', async () => {
    mockFindBazelExecutable.mockResolvedValueOnce('/tools/python')

    const result = await provisionPythonShim({ PATH: '/tools' }, cwd)

    expect(result).toEqual({ env: { PATH: '/tools' }, shimDir: undefined })
    expect(mockExecFileSync).toHaveBeenCalledWith(
      '/tools/python',
      ['-c', 'import sys\nprint(sys.version_info.major)'],
      expect.objectContaining({
        cwd,
        encoding: 'utf8',
        timeout: nativeProcess.platform === 'win32' ? 30_000 : 10_000,
      }),
    )
    expect(mockFindBazelExecutable).toHaveBeenCalledOnce()
  })

  it('adds a python alias when only python3 is installed', async () => {
    const python3 = path.resolve('/tools/python3')
    mockFindBazelExecutable
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(python3)

    const result = await provisionPythonShim({ PATH: '/tools' }, cwd)

    expect(result.shimDir).toBeDefined()
    expect(result.env['PATH']).toBe(`${result.shimDir}${path.delimiter}/tools`)
    await expect(
      fs.readlink(path.join(result.shimDir!, 'python')),
    ).resolves.toBe(python3)
    await fs.rm(result.shimDir!, { recursive: true, force: true })
  })

  it('falls back to python3 when python is present but is not Python 3', async () => {
    mockFindBazelExecutable
      .mockResolvedValueOnce('/tools/python2')
      .mockResolvedValueOnce('/tools/python3')
    mockExecFileSync.mockReturnValueOnce('2\n').mockReturnValueOnce('3\n')

    const result = await provisionPythonShim({ PATH: '/tools' }, cwd)

    expect(mockExecFileSync).toHaveBeenCalledTimes(2)
    expect(result.shimDir).toBeDefined()
    await fs.rm(result.shimDir!, { recursive: true, force: true })
  })

  it('falls back to python3 when the python command cannot execute', async () => {
    mockFindBazelExecutable
      .mockResolvedValueOnce('/tools/python')
      .mockResolvedValueOnce('/tools/python3')
    mockExecFileSync
      .mockImplementationOnce(() => {
        throw new Error('application alias is not configured')
      })
      .mockReturnValueOnce('3\n')

    const result = await provisionPythonShim({ PATH: '/tools' }, cwd)

    expect(result.shimDir).toBeDefined()
    expect(mockExecFileSync).toHaveBeenCalledTimes(2)
    await fs.rm(result.shimDir!, { recursive: true, force: true })
  })

  it('explains when neither interpreter name is available', async () => {
    await expect(provisionPythonShim({ PATH: '/tools' }, cwd)).rejects.toThrow(
      'Neither python nor python3 was found on PATH',
    )
    expect(mockExecFileSync).not.toHaveBeenCalled()
  })

  it('rejects a python3 command that does not run as Python 3', async () => {
    mockFindBazelExecutable
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('/tools/python3')
    mockExecFileSync.mockReturnValueOnce('2\n')

    await expect(provisionPythonShim({ PATH: '/tools' }, cwd)).rejects.toThrow(
      'Python 3 is required for Bazel manifest extraction',
    )
  })

  it('requires an explicit interpreter path in a standalone build', async () => {
    mockIsSea.mockReturnValue(true)

    await expect(provisionPythonShim({}, cwd)).rejects.toThrow(
      'Set SOCKET_CLI_PYTHON_PATH to an installed Python 3 executable',
    )
    expect(mockFindBazelExecutable).not.toHaveBeenCalled()
  })

  it('validates and aliases an explicit standalone Python 3 executable', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'python-shim-'))
    const executable = path.join(root, 'python3')
    await fs.writeFile(executable, '#!/bin/sh\n')
    await fs.chmod(executable, 0o755)
    mockIsSea.mockReturnValue(true)

    try {
      const result = await provisionPythonShim(
        { PATH: '/tools', SOCKET_CLI_PYTHON_PATH: executable },
        cwd,
      )

      expect(result.shimDir).toBeDefined()
      expect(result.env['PATH']).toBe(
        `${result.shimDir}${path.delimiter}/tools`,
      )
      await expect(
        fs.readlink(path.join(result.shimDir!, 'python')),
      ).resolves.toBe(executable)
      await expect(
        fs.readlink(path.join(result.shimDir!, 'python3')),
      ).resolves.toBe(executable)
      await fs.rm(result.shimDir!, { recursive: true, force: true })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('removes the shim directory if creating an interpreter alias fails', async () => {
    mockIsSea.mockReturnValue(true)
    const failure = new Error('Could not create symlink')
    vi.mocked(symlinkSync).mockImplementationOnce(() => {
      throw failure
    })

    await expect(
      provisionPythonShim(
        { SOCKET_CLI_PYTHON_PATH: nativeProcess.execPath },
        cwd,
      ),
    ).rejects.toBe(failure)
    const alias = vi.mocked(symlinkSync).mock.calls[0]?.[1]
    expect(typeof alias).toBe('string')
    await expect(fs.stat(path.dirname(String(alias)))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('explains when the configured interpreter fails to start within the timeout', async () => {
    mockIsSea.mockReturnValue(true)
    mockExecFileSync.mockImplementationOnce(() => {
      throw Object.assign(new Error('probe timed out'), { code: 'ETIMEDOUT' })
    })
    await expect(
      provisionPythonShim(
        { SOCKET_CLI_PYTHON_PATH: nativeProcess.execPath },
        cwd,
      ),
    ).rejects.toThrow('Retry once the interpreter can start normally')
  })

  it('rejects a missing explicit standalone interpreter path', async () => {
    mockIsSea.mockReturnValue(true)

    await expect(
      provisionPythonShim(
        {
          SOCKET_CLI_PYTHON_PATH: './missing-python',
        },
        cwd,
      ),
    ).rejects.toThrow('must point to an executable Python 3 binary')
  })

  it('rejects a standalone override that names a directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'python-shim-dir-'))
    mockIsSea.mockReturnValue(true)

    try {
      await expect(
        provisionPythonShim({ SOCKET_CLI_PYTHON_PATH: root }, cwd),
      ).rejects.toThrow('missing or not executable')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('uses the explicit python.exe directory for standalone Windows builds', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'python-shim-win-'))
    const executable = path.join(root, 'python.exe')
    await fs.writeFile(executable, 'windows python fixture')
    mockIsSea.mockReturnValue(true)
    setPlatform('win32')

    try {
      const result = await provisionPythonShim(
        { Path: 'C:\\tools', SOCKET_CLI_PYTHON_PATH: executable },
        cwd,
      )

      expect(result.shimDir).toBeUndefined()
      expect(result.env['PATH']).toContain(root)
      expect(mockExecFileSync).toHaveBeenCalledWith(
        executable,
        expect.any(Array),
        expect.objectContaining({ cwd }),
      )
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('requires standalone Windows overrides to name python.exe', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'python-shim-win-name-'),
    )
    const executable = path.join(root, 'python3.exe')
    await fs.writeFile(executable, 'windows python fixture')
    mockIsSea.mockReturnValue(true)
    setPlatform('win32')

    try {
      await expect(
        provisionPythonShim({ SOCKET_CLI_PYTHON_PATH: executable }, cwd),
      ).rejects.toThrow('must name python.exe on Windows')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects non-native and non-Python standalone Windows overrides', async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'python-shim-win-invalid-'),
    )
    const script = path.join(root, 'python.py')
    const wrongVersion = path.join(root, 'python.exe')
    await fs.writeFile(script, 'python launcher')
    await fs.writeFile(wrongVersion, 'python 2 fixture')
    mockIsSea.mockReturnValue(true)
    setPlatform('win32')

    try {
      await expect(
        provisionPythonShim({ SOCKET_CLI_PYTHON_PATH: script }, cwd),
      ).rejects.toThrow('point to a native Python 3 python.exe')

      mockExecFileSync.mockReturnValueOnce('2\n')
      await expect(
        provisionPythonShim({ SOCKET_CLI_PYTHON_PATH: wrongVersion }, cwd),
      ).rejects.toThrow('python.exe is on PATH')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('rejects Windows launchers and requires Python on PATH when no override is set', async () => {
    setPlatform('win32')
    mockFindBazelExecutable.mockResolvedValueOnce('/tools/python.cmd')
    await expect(
      provisionPythonShim({ PATH: 'C:\\tools' }, cwd),
    ).rejects.toThrow('Python batch launchers are not supported')

    mockFindBazelExecutable
      .mockReset()
      .mockResolvedValueOnce('/tools/python.exe')
    mockExecFileSync.mockReturnValueOnce('2\n')
    await expect(
      provisionPythonShim({ PATH: 'C:\\tools' }, cwd),
    ).rejects.toThrow('Python 3 is required for Bazel manifest extraction')

    mockFindBazelExecutable.mockReset().mockResolvedValue(undefined)
    await expect(
      provisionPythonShim({ PATH: 'C:\\tools' }, cwd),
    ).rejects.toThrow('Install Python 3 with the PATH option enabled')
  })
})

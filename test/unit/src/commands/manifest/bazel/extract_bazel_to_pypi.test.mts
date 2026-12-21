import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock the helpers BEFORE importing the orchestrator.
vi.mock(
  '../../../../../../src/commands/manifest/bazel/workspace-detect.mts',
  () => ({
    detectWorkspaceMode: vi.fn(),
    getBazelInvocationFlags: vi.fn(() => []),
  }),
)
vi.mock(
  '../../../../../../src/commands/manifest/bazel/cleanup.mts',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../../../src/commands/manifest/bazel/cleanup.mts')
    >()),
    cleanUpBazelOutputRoot: vi.fn(async (root: string) => {
      rmSync(root, { recursive: true, force: true })
      return true
    }),
  }),
)
vi.mock('../../../../../../src/commands/manifest/bazel/bin-detect.mts', () => ({
  resolveBazelBinary: vi.fn(async () => '/usr/local/bin/bazel'),
}))
vi.mock(
  '../../../../../../src/commands/manifest/bazel/pypi-discovery.mts',
  () => ({
    discoverPypiHubs: vi.fn(),
    parseBazelModPipExtensionCandidates: vi.fn(() => [
      {
        hubName: 'pypi',
        pythonVersion: '3.12',
        requirementsLockLabel: '//:requirements_lock.txt',
        source: 'bazel-mod-show-extension',
        workspaceMode: 'bzlmod',
      },
    ]),
    parseVisibleRepoCandidates: vi.fn(() => []),
  }),
)
const { probe } = vi.hoisted(() => ({
  probe: async () => ({ code: 0, stdout: '@pypi//requests:pkg\n', stderr: '' }),
}))
vi.mock(
  '../../../../../../src/commands/manifest/bazel/query-runner.mts',
  () => ({
    buildPypiProbeFor: vi.fn(() => probe),
    runBazelModShowVisibleRepos: vi.fn(async () => ({
      code: 0,
      stderr: '',
      stdout: '',
    })),
    runBazelModShowPipExtension: vi.fn(async () => ({
      code: 0,
      stderr: '',
      stdout:
        'pip.parse(hub_name="pypi", python_version="3.12", requirements_lock="//:requirements_lock.txt")\nuse_repo(pip, "pypi")\n',
    })),
    runBazelQuery: vi.fn(),
  }),
)
vi.mock(
  '../../../../../../src/commands/manifest/bazel/output-base-check.mts',
  () => ({
    validateOutputBase: vi.fn(),
  }),
)
vi.mock(
  '../../../../../../src/commands/manifest/bazel/python-shim.mts',
  () => ({
    provisionPythonShim: vi.fn(async (env: NodeJS.ProcessEnv) => ({
      env,
      shimDir: undefined,
    })),
  }),
)

import { cleanUpBazelOutputRoot } from '../../../../../../src/commands/manifest/bazel/cleanup.mts'
import { extractBazelToPypi as extractBazelToPypiImpl } from '../../../../../../src/commands/manifest/bazel/extract_bazel_to_pypi.mts'
import { validateOutputBase } from '../../../../../../src/commands/manifest/bazel/output-base-check.mts'
import { BazelTimeoutError } from '../../../../../../src/commands/manifest/bazel/process.mts'
import {
  discoverPypiHubs,
  parseBazelModPipExtensionCandidates,
} from '../../../../../../src/commands/manifest/bazel/pypi-discovery.mts'
import { provisionPythonShim } from '../../../../../../src/commands/manifest/bazel/python-shim.mts'
import {
  runBazelModShowPipExtension,
  runBazelQuery,
} from '../../../../../../src/commands/manifest/bazel/query-runner.mts'
import { detectWorkspaceMode } from '../../../../../../src/commands/manifest/bazel/workspace-detect.mts'

import type { ExtractBazelToPypiResult } from '../../../../../../src/commands/manifest/bazel/extract_bazel_to_pypi.mts'

const extractBazelToPypi = (
  options: Parameters<typeof extractBazelToPypiImpl>[0],
) => extractBazelToPypiImpl({ ...options, platform: 'linux' })

describe('extractBazelToPypi', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'bazel-extract-'))
    vi.mocked(detectWorkspaceMode).mockReturnValue({
      bzlmod: true,
      workspace: false,
    })
    vi.mocked(parseBazelModPipExtensionCandidates).mockReturnValue([
      {
        hubName: 'pypi',
        pythonVersion: '3.12',
        requirementsLockLabel: '//:requirements_lock.txt',
        source: 'bazel-mod-show-extension',
        workspaceMode: 'bzlmod',
      },
    ])
    process.exitCode = 0
  })

  it('rejects Windows explicitly because PyPI extraction is unsupported there', async () => {
    const result = await extractBazelToPypiImpl({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      platform: 'win32',
      verbose: false,
    })
    expect(result).toEqual({ artifactCount: 0, ok: false })
    expect(provisionPythonShim).not.toHaveBeenCalled()
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
    vi.resetAllMocks()
    process.exitCode = 0
  })

  it('writes requirements.txt with sorted name==version lines', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout: '@pypi//requests:pkg\n@pypi//numpy:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg\n@pypi//numpy:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=numpy\npypi_version=2.4.4',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=requests\npypi_version=2.33.1',
        stderr: '',
      })

    // Create a requirements_lock.txt in the temp dir.
    const lockPath = path.join(tmp, 'requirements_lock.txt')
    writeFileSync(lockPath, 'requests==2.33.1\n', 'utf8')

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(result).toEqual({
      artifactCount: expect.any(Number),
      manifestPath: path.join(tmp, 'requirements.txt'),
      ok: true,
    })

    const content = readFileSync(path.join(tmp, 'requirements.txt'), 'utf8')
    expect(content).toContain('requests==2.33.1')
  })

  it('writes to .socket-auto-manifest/requirements.txt when outLayout is flat', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=requests\npypi_version=2.33.1',
        stderr: '',
      })

    writeFileSync(
      path.join(tmp, 'requirements_lock.txt'),
      'requests==2.33.1\n',
      'utf8',
    )

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })

    expect(result.manifestPath).toBe(
      path.join(tmp, '.socket-auto-manifest', 'requirements.txt'),
    )
    expect(
      existsSync(path.join(tmp, '.socket-auto-manifest', 'requirements.txt')),
    ).toBe(true)
    expect(existsSync(path.join(tmp, 'requirements.txt'))).toBe(false)
  })

  it('returns noEcosystemFound when no hubs and explicitEcosystem=true', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(new Map())

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
      explicitEcosystem: true,
    })

    expect(result).toEqual({
      artifactCount: 0,
      ok: false,
      noEcosystemFound: true,
    })
  })

  it('returns noEcosystemFound when no hubs in auto mode', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(new Map())

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(result).toEqual({
      artifactCount: 0,
      ok: false,
      noEcosystemFound: true,
    })
  })

  it('handles lockfile-vs-spoke divergence by preferring lockfile', async () => {
    const { logger } = await import('../../../../../../src/utils/logger.mts')
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=requests\npypi_version=3.0.0',
        stderr: '',
      })

    writeFileSync(
      path.join(tmp, 'requirements_lock.txt'),
      'requests==2.33.1\n',
      'utf8',
    )

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: true,
    })

    expect(result.ok).toBe(true)
    const content = readFileSync(result.manifestPath!, 'utf8')
    expect(content).toContain('requests==2.33.1')
    expect(content).not.toContain('requests==3.0.0')
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Version divergence for @pypi//requests:pkg'),
    )
    warn.mockRestore()
  })

  it('deduplicates normalized package lines and avoids querying the same spoke twice', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout:
              '@pypi//charset_normalizer:pkg\n@pypi//charset-normalizer:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//charset_normalizer:pkg\n@pypi//charset-normalizer:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=charset-normalizer\npypi_version=3.4.7',
        stderr: '',
      })

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: true,
    })

    expect(result.ok).toBe(true)
    expect(runBazelQuery).toHaveBeenCalledTimes(2)
    const content = readFileSync(result.manifestPath!, 'utf8')
    // Should only appear once (deduped).
    const matches = content.match(/charset-normalizer==3\.4\.7/g)
    expect(matches?.length).toBe(1)
  })

  it('returns failure without mutating process.exitCode when conflicting versions exist', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
        [
          'other',
          {
            hubName: 'other',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@other//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg\n@other//requests:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=requests\npypi_version=3.0.0',
        stderr: '',
      })

    writeFileSync(
      path.join(tmp, 'requirements_lock.txt'),
      'requests==2.33.1\n',
      'utf8',
    )

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(process.exitCode).toBe(0)
    expect(result.ok).toBe(false)
  })

  it('returns failure when a lockfile has conflicting normalized entries', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout: '@pypi//foo_bar:pkg',
          },
        ],
      ]),
    )

    writeFileSync(
      path.join(tmp, 'requirements_lock.txt'),
      'foo-bar==1.0.0\nFoo_Bar==2.0.0\n',
      'utf8',
    )

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(process.exitCode).toBe(0)
    expect(result.ok).toBe(false)
    expect(runBazelQuery).not.toHaveBeenCalled()
  })

  it('does not query spoke tags for packages resolved by the lockfile', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery).mockResolvedValueOnce({
      code: 0,
      stdout: '@pypi//requests:pkg',
      stderr: '',
    })

    writeFileSync(
      path.join(tmp, 'requirements_lock.txt'),
      'requests==2.33.1\n',
      'utf8',
    )

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(result.ok).toBe(true)
    expect(runBazelQuery).toHaveBeenCalledTimes(1)
  })

  it('resolves hub aliases to spoke targets before parsing PyPI metadata', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'alias(name = "pkg", actual = "@pypi_requests//:pkg")',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=requests\npypi_version=2.33.1',
        stderr: '',
      })

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(result.ok).toBe(true)
    expect(readFileSync(result.manifestPath!, 'utf8')).toBe(
      'requests==2.33.1\n',
    )
    expect(runBazelQuery).toHaveBeenLastCalledWith(
      '@pypi_requests//:pkg',
      expect.any(Object),
    )
  })

  it('calls validateOutputBase when bazelOutputBase is set', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(new Map())
    await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: tmp,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })
    expect(vi.mocked(validateOutputBase)).toHaveBeenCalledWith(tmp, tmp)
  })

  it('passes bazel mod show_extension candidates into discovery first', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(new Map())

    await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(runBazelModShowPipExtension).toHaveBeenCalled()
    expect(discoverPypiHubs).toHaveBeenCalledWith(
      tmp,
      expect.any(Function),
      [],
      false,
      [
        {
          hubName: 'pypi',
          pythonVersion: '3.12',
          requirementsLockLabel: '//:requirements_lock.txt',
          source: 'bazel-mod-show-extension',
          workspaceMode: 'bzlmod',
        },
      ],
    )
  })

  it('logs Bzlmod fallbacks and reached-query failures in verbose mode', async () => {
    const { logger } = await import('../../../../../../src/utils/logger.mts')
    const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)
    vi.mocked(runBazelModShowPipExtension).mockResolvedValueOnce({
      code: 1,
      stderr: 'extension command unavailable',
      stdout: '',
    })
    const { runBazelModShowVisibleRepos } = await import(
      '../../../../../../src/commands/manifest/bazel/query-runner.mts'
    )
    vi.mocked(runBazelModShowVisibleRepos).mockResolvedValueOnce({
      code: 1,
      stderr: 'repo mapping unavailable',
      stdout: '',
    })
    vi.mocked(discoverPypiHubs).mockResolvedValue(new Map())

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: true,
    })

    expect(result.noEcosystemFound).toBe(true)
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('show_extension failed'),
      'extension command unavailable',
    )
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('show_repo failed'),
      'repo mapping unavailable',
    )
    log.mockRestore()
  })

  it('keeps existing requirements when the workspace query fails', async () => {
    const { logger } = await import('../../../../../../src/utils/logger.mts')
    const fail = vi.spyOn(logger, 'fail').mockImplementation(() => logger)
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery).mockResolvedValueOnce({
      code: 1,
      stderr: 'query failed',
      stdout: '',
    })

    const previous = path.join(tmp, 'requirements.txt')
    writeFileSync(previous, 'requests==2.33.1\n')

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(result).toMatchObject({ artifactCount: 0, ok: false })
    expect(fail).toHaveBeenCalledWith(
      expect.stringContaining(
        'Bazel could not query the PyPI dependency graph',
      ),
    )
    expect(readFileSync(previous, 'utf8')).toBe('requests==2.33.1\n')
    expect(cleanUpBazelOutputRoot).toHaveBeenCalledWith(
      expect.any(String),
      new Map([
        [tmp, expect.objectContaining({ outputUserRoot: expect.any(String) })],
      ]),
    )
    fail.mockRestore()
  })

  it('queries the graph once for multiple hubs and preserves the configured timeout', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map(
        ['pypi', 'extra'].map(hubName => [
          hubName,
          {
            hubName,
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '',
            requirementsLockLabel: '//:requirements_lock.txt',
          },
        ]),
      ),
    )
    writeFileSync(
      path.join(tmp, 'requirements_lock.txt'),
      'requests==2.33.1\nnumpy==2.4.4\n',
    )
    vi.mocked(runBazelQuery).mockResolvedValueOnce({
      code: 0,
      stdout: '@pypi//requests:pkg\n@extra//numpy:pkg',
      stderr: '',
    })

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      perRepoTimeoutMs: 30_000,
      verbose: false,
    })

    expect(result).toMatchObject({ artifactCount: 2, ok: true })
    expect(runBazelQuery).toHaveBeenCalledOnce()
    expect(runBazelQuery).toHaveBeenCalledWith(
      expect.stringContaining('deps(kind('),
      expect.objectContaining({
        outputUserRoot: expect.any(String),
        timeoutMs: 30_000,
      }),
      'label',
    )
  })

  it('keeps existing requirements when a required spoke query times out', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '',
            requirementsLockLabel: '//:requirements_lock.txt',
          },
        ],
      ]),
    )
    const manifest = path.join(tmp, 'requirements.txt')
    writeFileSync(manifest, 'original==1.0\n')
    writeFileSync(path.join(tmp, 'requirements_lock.txt'), 'requests==2.33.1\n')
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg\n@pypi//numpy:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: -1,
        stdout: '',
        stderr: '',
        timeoutError: new BazelTimeoutError(30_000, undefined),
      })

    const result = await extractBazelToPypi({
      cwd: tmp,
      out: tmp,
      perRepoTimeoutMs: 30_000,
      verbose: false,
    })
    expect(result).toEqual({ artifactCount: 0, ok: false })
    expect(readFileSync(manifest, 'utf8')).toBe('original==1.0\n')
  })

  it.each(['empty graph', 'graph timeout', 'alias timeout'] as const)(
    'preserves the previous manifest after a %s',
    async scenario => {
      vi.mocked(discoverPypiHubs).mockResolvedValue(
        new Map([
          [
            'pypi',
            {
              hubName: 'pypi',
              probeStdout: '@pypi//requests:pkg',
              source: 'MODULE.bazel',
              workspaceMode: 'bzlmod',
            },
          ],
        ]),
      )
      const timeout = {
        code: -1,
        stderr: '',
        stdout: '',
        timeoutError: new BazelTimeoutError(30_000, undefined),
      }
      const query = vi.mocked(runBazelQuery)
      if (scenario === 'graph timeout') {
        query.mockResolvedValueOnce(timeout)
      } else if (scenario === 'empty graph') {
        query.mockResolvedValueOnce({
          code: 0,
          stderr: '',
          stdout: '//:application',
        })
      } else {
        query
          .mockResolvedValueOnce({
            code: 0,
            stderr: '',
            stdout: '@pypi//requests:pkg',
          })
          .mockResolvedValueOnce({
            code: 0,
            stderr: '',
            stdout: 'alias(name = "pkg", actual = "@pypi_requests//:pkg")',
          })
          .mockResolvedValueOnce(timeout)
      }

      const manifest = path.join(tmp, 'requirements.txt')
      writeFileSync(manifest, 'original==1.0\n')
      await expect(
        extractBazelToPypi({
          cwd: tmp,
          out: tmp,
          perRepoTimeoutMs: 30_000,
          verbose: false,
        }),
      ).resolves.toEqual({ artifactCount: 0, ok: false })
      expect(readFileSync(manifest, 'utf8')).toBe('original==1.0\n')
      if (scenario === 'alias timeout') {
        expect(query).toHaveBeenLastCalledWith(
          '@pypi_requests//:pkg',
          expect.objectContaining({ timeoutMs: 30_000 }),
        )
      }
    },
  )

  it('sorts mixed-case names and removes the Python shim', async () => {
    const remove = vi.spyOn(
      await import('../../../../../../src/commands/manifest/bazel/cleanup.mts'),
      'removeBazelTempdir',
    )
    vi.mocked(provisionPythonShim).mockResolvedValueOnce({
      env: process.env,
      shimDir: path.join(tmp, 'python-shim'),
    })
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@pypi//alpha:pkg\n@pypi//Zulu:pkg\n@pypi//Beta:pkg',
          },
        ],
        [
          'other',
          {
            hubName: 'other',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@other//alpha:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout:
          '@pypi//alpha:pkg\n@pypi//Zulu:pkg\n@pypi//Beta:pkg\n@other//alpha:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=alpha\npypi_version=1.0.0',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=Zulu\npypi_version=1.0.0',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=Beta\npypi_version=1.0.0',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=Alpha\npypi_version=1.0.0',
        stderr: '',
      })

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(result.ok).toBe(true)
    expect(readFileSync(result.manifestPath!, 'utf8')).toBe(
      'alpha==1.0.0\nAlpha==1.0.0\nBeta==1.0.0\nZulu==1.0.0\n',
    )
    expect(remove).toHaveBeenCalledWith(path.join(tmp, 'python-shim'))
    remove.mockRestore()
  })

  it('logs and skips a reached package when its spoke query fails', async () => {
    const { logger } = await import('../../../../../../src/utils/logger.mts')
    const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 1,
        stdout: '',
        stderr: 'spoke query unavailable',
      })

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: true,
    })

    expect(result).toMatchObject({ artifactCount: 0, ok: false })
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        'spoke build query failed for @pypi//requests:pkg:',
      ),
      'spoke query unavailable',
    )
    log.mockRestore()
  })

  it('logs an unavailable alias target and skips the unresolved package', async () => {
    const { logger } = await import('../../../../../../src/utils/logger.mts')
    const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//requests:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'alias(name = "pkg", actual = "@pypi_requests//:pkg")',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 1,
        stdout: '',
        stderr: 'alias target unavailable',
      })

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: true,
    })

    expect(result).toMatchObject({ artifactCount: 0, ok: false })
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        'spoke actual query failed for @pypi_requests//:pkg:',
      ),
      'alias target unavailable',
    )
    log.mockRestore()
  })

  it('warns when the workspace directory is missing before reporting no ecosystem', async () => {
    const { logger } = await import('../../../../../../src/utils/logger.mts')
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger)
    vi.mocked(discoverPypiHubs).mockResolvedValue(new Map())
    const missingCwd = path.join(tmp, 'does-not-exist')

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: missingCwd,
      out: tmp,
      verbose: false,
    })

    expect(result.noEcosystemFound).toBe(true)
    expect(warn).toHaveBeenCalledWith(
      `Warning: cwd does not exist: ${missingCwd}`,
    )
    warn.mockRestore()
  })

  it('logs a failed reached-label query in verbose mode', async () => {
    const { logger } = await import('../../../../../../src/utils/logger.mts')
    const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            probeStdout: '@pypi//requests:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery).mockResolvedValueOnce({
      code: 1,
      stderr: 'reached query unavailable',
      stdout: '',
    })

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: true,
    })

    expect(result).toMatchObject({ artifactCount: 0, ok: false })
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('PyPI workspace query failed:'),
      'reached query unavailable',
    )
    log.mockRestore()
  })

  it('writes a normalized package once when Bazel reports a duplicate label', async () => {
    vi.mocked(discoverPypiHubs).mockResolvedValue(
      new Map([
        [
          'pypi',
          {
            hubName: 'pypi',
            source: 'MODULE.bazel',
            workspaceMode: 'bzlmod',
            requirementsLockLabel: '//:requirements_lock.txt',
            probeStdout:
              '@pypi//charset_normalizer:pkg\n@pypi//charset_normalizer:pkg',
          },
        ],
      ]),
    )
    vi.mocked(runBazelQuery)
      .mockResolvedValueOnce({
        code: 0,
        stdout: '@pypi//charset_normalizer:pkg\n@pypi//charset_normalizer:pkg',
        stderr: '',
      })
      .mockResolvedValueOnce({
        code: 0,
        stdout: 'pypi_name=charset-normalizer\npypi_version=3.4.7',
        stderr: '',
      })
    writeFileSync(
      path.join(tmp, 'requirements_lock.txt'),
      'charset-normalizer==3.4.7\n',
      'utf8',
    )

    const result = await extractBazelToPypi({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      verbose: false,
    })

    expect(result.ok).toBe(true)
    const content = readFileSync(result.manifestPath!, 'utf8')
    expect(content.match(/charset-normalizer==3\.4\.7/g)).toHaveLength(1)
  })
})

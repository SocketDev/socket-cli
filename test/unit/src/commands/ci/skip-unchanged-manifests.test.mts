import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../src/utils/spawn.mts', () => ({ spawn: vi.fn() }))

import {
  checkCiManifestChanges,
  hasTrackedManifestInputs,
} from '../../../../../src/commands/ci/skip-unchanged-manifests.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'

const supportedFiles = {
  npm: {
    manifest: { pattern: 'package.json' },
    lock: { pattern: 'package-lock.json' },
  },
} as never
const mockSpawn = vi.mocked(spawn)
const baseCommitHash = 'a'.repeat(40)

beforeEach(() => {
  mockSpawn.mockReset()
})

describe('checkCiManifestChanges', () => {
  it('skips a clean PR range containing only source changes', async () => {
    mockSpawn
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
      .mockResolvedValueOnce({
        stdout:
          ':100644 100644 abc def M\0src/index.ts\0:100644 100644 abc def M\0README.md\0',
        stderr: '',
        code: 0,
      } as never)

    await expect(
      checkCiManifestChanges({
        baseCommitHash,
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({
      decision: 'skip',
      changedFiles: ['src/index.ts', 'README.md'],
    })
  })

  it.each([
    ['manifest change', 'package.json', 'supported-manifest-changed'],
    ['manifest deletion', 'package-lock.json', 'supported-manifest-changed'],
  ])('scans when a %s is present', async (_label, file, reason) => {
    mockSpawn
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
      .mockResolvedValueOnce({
        stdout: `:100644 100644 abc def M\0${file}\0`,
        stderr: '',
        code: 0,
      } as never)

    await expect(
      checkCiManifestChanges({
        baseCommitHash,
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({ decision: 'scan', reason })
  })

  it('scans when the base SHA is missing or the checkout is dirty', async () => {
    await expect(
      checkCiManifestChanges({
        baseCommitHash: undefined,
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({ decision: 'scan', reason: 'missing-base-commit' })

    mockSpawn.mockResolvedValueOnce({
      stdout: '?? generated.json',
      stderr: '',
      code: 0,
    } as never)
    await expect(
      checkCiManifestChanges({
        baseCommitHash,
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({ decision: 'scan', reason: 'working-tree-not-clean' })
  })

  it('scans on shallow history or an unavailable Git range', async () => {
    mockSpawn
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
      .mockRejectedValueOnce(new Error('bad revision'))

    await expect(
      checkCiManifestChanges({
        baseCommitHash: 'b'.repeat(40),
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({ decision: 'scan', reason: 'git-range-unavailable' })
  })

  it('keeps a rename away from a manifest and a symlink change on the scan path', async () => {
    mockSpawn
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
      .mockResolvedValueOnce({
        stdout:
          ':100644 000000 abc 000000 D\0package.json\0:000000 100644 000000 def A\0src/package.json\0',
        stderr: '',
        code: 0,
      } as never)
    await expect(
      checkCiManifestChanges({ baseCommitHash, cwd: '/repo', supportedFiles }),
    ).resolves.toEqual({
      decision: 'scan',
      reason: 'supported-manifest-changed',
    })
    expect(mockSpawn.mock.calls[1]?.[1]).toContain('--no-renames')

    mockSpawn
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
      .mockResolvedValueOnce({
        stdout: ':100644 120000 abc def M\0src/link\0',
        stderr: '',
        code: 0,
      } as never)
    await expect(
      checkCiManifestChanges({ baseCommitHash, cwd: '/repo', supportedFiles }),
    ).resolves.toEqual({
      decision: 'scan',
      reason: 'link-or-submodule-changed',
    })
  })

  it('scans when a submodule is removed', async () => {
    mockSpawn
      .mockResolvedValueOnce({ stdout: '' } as never)
      .mockResolvedValueOnce({
        stdout: ':160000 000000 abc 000 D\0vendor/lib\0',
      } as never)
    await expect(
      checkCiManifestChanges({ baseCommitHash, cwd: '/repo', supportedFiles }),
    ).resolves.toEqual({
      decision: 'scan',
      reason: 'link-or-submodule-changed',
    })
  })

  it('scans when configuration changed or the range has no changed files', async () => {
    mockSpawn
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
      .mockResolvedValueOnce({
        stdout: ':100644 100644 abc def M\0socket.yml\0',
        stderr: '',
        code: 0,
      } as never)
    await expect(
      checkCiManifestChanges({
        baseCommitHash,
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({
      decision: 'scan',
      reason: 'scan-configuration-changed',
    })

    mockSpawn
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
      .mockResolvedValueOnce({ stdout: '', stderr: '', code: 0 } as never)
    await expect(
      checkCiManifestChanges({
        baseCommitHash,
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({ decision: 'scan', reason: 'empty-change-set' })
  })

  it('scans when supported-file classification throws', async () => {
    // A command failure cannot be interpreted as proof of a source-only diff.
    mockSpawn.mockRejectedValueOnce(new Error('not a Git worktree'))
    await expect(
      checkCiManifestChanges({
        baseCommitHash,
        cwd: '/not-a-repository',
        supportedFiles,
      }),
    ).resolves.toEqual({ decision: 'scan', reason: 'git-range-unavailable' })
  })

  it('scans when the base SHA or supported patterns are invalid', async () => {
    await expect(
      checkCiManifestChanges({
        baseCommitHash: 'not-a-sha',
        cwd: '/repo',
        supportedFiles,
      }),
    ).resolves.toEqual({ decision: 'scan', reason: 'invalid-base-commit' })
    await expect(
      checkCiManifestChanges({
        baseCommitHash,
        cwd: '/repo',
        supportedFiles: {} as never,
      }),
    ).resolves.toEqual({
      decision: 'scan',
      reason: 'no-supported-file-patterns',
    })
  })
})

it('requires each discovered manifest to be tracked and regular before skipping', async () => {
  const manifest = '100644 abc 0\tpackage.json\0'
  mockSpawn.mockResolvedValue({ stdout: manifest } as never)
  expect(await hasTrackedManifestInputs('/repo', ['package.json'])).toBe(true)
  expect(
    await hasTrackedManifestInputs('/repo', ['generated/pnpm-lock.yaml']),
  ).toBe(false)
  mockSpawn.mockResolvedValue({
    stdout: manifest + '120000 def 0\tdeps/package.json\0',
  } as never)
  expect(await hasTrackedManifestInputs('/repo', ['deps/package.json'])).toBe(
    false,
  )
})

it.each([
  ['vendor/package.json', 'skip'],
  ['vendor/lib/package-lock.json', 'skip'],
  ['src/vendor/package.json', 'scan'],
  ['package.json', 'scan'],
] as const)('checks the root glob against %s', async (file, decision) => {
  mockSpawn
    .mockResolvedValueOnce({ stdout: '' } as never)
    .mockResolvedValueOnce({
      stdout: `:100644 100644 abc def M\0${file}\0`,
    } as never)
    .mockResolvedValueOnce({ stdout: Buffer.from('\n') } as never)
  const result = await checkCiManifestChanges({
    additionalIgnores: ['vendor/**'],
    baseCommitHash,
    cwd: '/repo',
    supportedFiles,
  })
  expect(result.decision).toBe(decision)
})

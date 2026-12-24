import {
  existsSync,
  promises as fs,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockFetchListAllRepos = vi.hoisted(() => vi.fn())
const mockConfirm = vi.hoisted(() => vi.fn())
const mockSelect = vi.hoisted(() => vi.fn())
const mockGithubApiRequest = vi.hoisted(() => vi.fn())
const mockApiFetch = vi.hoisted(() => vi.fn())
const mockFetchSupportedScanFileNames = vi.hoisted(() => vi.fn())
const mockHandleCreateNewScan = vi.hoisted(() => vi.fn())
const mockLogger = vi.hoisted(() => ({
  error: vi.fn(),
  fail: vi.fn(),
  group: vi.fn(),
  groupEnd: vi.fn(),
  info: vi.fn(),
  log: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
}))

vi.mock(
  '../../../../../src/commands/repository/fetch-list-all-repos.mts',
  () => ({
    fetchListAllRepos: mockFetchListAllRepos,
  }),
)
vi.mock(
  '../../../../../src/commands/scan/fetch-supported-scan-file-names.mts',
  () => ({
    fetchSupportedScanFileNames: mockFetchSupportedScanFileNames,
  }),
)
vi.mock('../../../../../src/commands/scan/handle-create-new-scan.mts', () => ({
  handleCreateNewScan: mockHandleCreateNewScan,
}))
vi.mock('../../../../../src/utils/api.mts', () => ({ apiFetch: mockApiFetch }))
vi.mock('../../../../../src/utils/prompts.mts', () => ({
  confirm: mockConfirm,
  select: mockSelect,
}))
vi.mock('../../../../../src/utils/github-errors.mts', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('../../../../../src/utils/github-errors.mts')
    >()
  return { ...actual, githubApiRequest: mockGithubApiRequest }
})
vi.mock('../../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))

import {
  createScanFromGithub,
  runGithubScanLoop,
} from '../../../../../src/commands/scan/create-scan-from-github.mts'
import { handleCreateGithubScan } from '../../../../../src/commands/scan/handle-create-github-scan.mts'
import {
  GITHUB_ERR_AUTH_FAILED,
  GITHUB_ERR_RATE_LIMIT,
} from '../../../../../src/utils/github-errors.mts'

import type { CResult } from '../../../../../src/types.mts'

type ScanResult = CResult<{ scanCreated: boolean }>

// Build a scanRepoFn from a map of repo -> canned result, recording the
// order of calls so we can assert the loop stops early on blocking errors.
// No module mocking — this is a plain function injected into the loop.
function fakeScanner(results: Record<string, ScanResult>): {
  fn: (repoSlug: string) => Promise<ScanResult>
  calls: string[]
} {
  const calls: string[] = []
  return {
    calls,
    fn: (repoSlug: string) => {
      calls.push(repoSlug)
      return Promise.resolve(results[repoSlug]!)
    },
  }
}

const scanned: ScanResult = { ok: true, data: { scanCreated: true } }
const emptyRepo: ScanResult = { ok: true, data: { scanCreated: false } }
const noManifests: ScanResult = {
  ok: false,
  message: 'No manifest files found',
  cause: 'No supported manifest files were found.',
}
const rateLimited: ScanResult = {
  ok: false,
  message: GITHUB_ERR_RATE_LIMIT,
  cause: 'GitHub API rate limit exceeded on the supplied token.',
}
const authFailed: ScanResult = {
  ok: false,
  message: GITHUB_ERR_AUTH_FAILED,
  cause: 'GitHub authentication failed.',
}

describe('runGithubScanLoop GitHub blocking-error handling', () => {
  it('stops and returns ok:false on a GitHub rate limit', async () => {
    const scanner = fakeScanner({
      'repo-a': rateLimited,
      'repo-b': scanned,
      'repo-c': scanned,
    })
    const result = await runGithubScanLoop(
      ['repo-a', 'repo-b', 'repo-c'],
      scanner.fn,
    )
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.message).toBe(GITHUB_ERR_RATE_LIMIT)
    // Loop stopped after the first repo — no quota burned on the rest.
    expect(scanner.calls).toEqual(['repo-a'])
  })

  it('stops and returns ok:false on a GitHub auth failure', async () => {
    const scanner = fakeScanner({ 'repo-a': authFailed, 'repo-b': scanned })
    const result = await runGithubScanLoop(['repo-a', 'repo-b'], scanner.fn)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.message).toBe(GITHUB_ERR_AUTH_FAILED)
    expect(scanner.calls).toEqual(['repo-a'])
  })

  it('carries the rate-limit cause through so the CLI can print it', async () => {
    const scanner = fakeScanner({ 'repo-a': { ...rateLimited, code: 3 } })
    const result = await runGithubScanLoop(['repo-a'], scanner.fn)
    expect(result).toMatchObject({
      ok: false,
      code: 3,
      cause: expect.stringContaining('rate limit'),
    })
  })

  it('succeeds when a repo has no manifests but the tree was empty', async () => {
    const scanner = fakeScanner({ 'repo-a': emptyRepo, 'repo-b': emptyRepo })
    const result = await runGithubScanLoop(['repo-a', 'repo-b'], scanner.fn)
    expect(result.ok).toBe(true)
    expect(scanner.calls).toEqual(['repo-a', 'repo-b'])
  })

  it('succeeds when at least one repo produced a scan', async () => {
    const scanner = fakeScanner({ 'repo-a': noManifests, 'repo-b': scanned })
    const result = await runGithubScanLoop(['repo-a', 'repo-b'], scanner.fn)
    expect(result.ok).toBe(true)
    // Both repos are attempted; a non-blocking failure does not stop the loop.
    expect(scanner.calls).toEqual(['repo-a', 'repo-b'])
  })

  it('fails when every repo errored for a non-blocking reason', async () => {
    const scanner = fakeScanner({
      'repo-a': noManifests,
      'repo-b': noManifests,
    })
    const result = await runGithubScanLoop(['repo-a', 'repo-b'], scanner.fn)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.message).toBe('All repos failed to scan')
  })
})

const baseGithubScanOptions = {
  all: true,
  githubApiUrl: 'https://api.github.test',
  githubToken: 'github-token',
  interactive: false,
  orgGithub: 'socketdev',
  orgSlug: 'socket-org',
  outputKind: 'json' as const,
  repos: '',
}

describe('GitHub repository scan selection', () => {
  let previousExitCode: typeof process.exitCode

  beforeEach(() => {
    previousExitCode = process.exitCode
    process.exitCode = 0
    vi.clearAllMocks()
    mockHandleCreateNewScan.mockResolvedValue(undefined)
  })

  afterEach(() => {
    process.exitCode = previousExitCode
    vi.restoreAllMocks()
  })

  it('returns the repository listing error before starting scans', async () => {
    mockFetchListAllRepos.mockResolvedValue({
      ok: false,
      message: 'repository listing unavailable',
      cause: 'Socket API request failed',
    })

    await handleCreateGithubScan(baseGithubScanOptions)
    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).not.toHaveBeenCalled()
    expect(mockLogger.log).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(mockLogger.log.mock.lastCall?.[0]))).toEqual({
      ok: false,
      message: 'repository listing unavailable',
      cause: 'Socket API request failed',
    })
    expect(mockGithubApiRequest).not.toHaveBeenCalled()
  })

  it.each([
    { previous: 0, code: 3, expected: 3 },
    { previous: 0, code: 0, expected: 1 },
    { previous: 2, code: 3, expected: 2 },
  ])(
    'reports a text failure once with exit code $expected (previous $previous, result $code)',
    async ({ code, expected, previous }) => {
      process.exitCode = previous
      mockFetchListAllRepos.mockResolvedValue({
        ok: false,
        code,
        message: 'repository listing unavailable',
        cause: 'Socket API request failed',
      })

      await handleCreateGithubScan({
        ...baseGithubScanOptions,
        outputKind: 'text',
      })

      expect(process.exitCode).toBe(expected)
      expect(mockLogger.fail).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('Socket API request failed'),
      )
      expect(mockLogger.success).not.toHaveBeenCalled()
    },
  )

  it('explains that no repositories were found when the API returns an empty list', async () => {
    mockFetchListAllRepos.mockResolvedValue({
      ok: true,
      data: { results: [] },
    })

    await expect(
      createScanFromGithub(baseGithubScanOptions),
    ).resolves.toMatchObject({
      ok: false,
      message: 'No repo found',
      cause: expect.stringContaining('zero repos'),
    })
  })

  it('stops when the user cancels confirmation for a large all-repository scan', async () => {
    mockFetchListAllRepos.mockResolvedValue({
      ok: true,
      data: {
        results: Array.from({ length: 11 }, (_, index) => ({
          slug: `repo-${index}`,
        })),
      },
    })
    mockConfirm.mockResolvedValue(false)

    await expect(
      createScanFromGithub({ ...baseGithubScanOptions, interactive: true }),
    ).resolves.toEqual({
      ok: false,
      message: 'User canceled',
      cause: 'Action canceled by user',
    })
    expect(mockConfirm).toHaveBeenCalledWith({
      message: 'Are you sure you want to run this for 11 repos?',
      default: false,
    })
    expect(mockGithubApiRequest).not.toHaveBeenCalled()
  })

  it('continues a confirmed all-repository scan and reports the repo failures', async () => {
    mockFetchListAllRepos.mockResolvedValue({
      ok: true,
      data: {
        results: Array.from({ length: 11 }, (_, index) => ({
          slug: `repo-${index}`,
        })),
      },
    })
    mockConfirm.mockResolvedValue(true)
    mockGithubApiRequest.mockResolvedValue({
      ok: false,
      message: 'repository unavailable',
      cause: 'GitHub returned 404',
    })

    await expect(
      createScanFromGithub({ ...baseGithubScanOptions, interactive: true }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
    })

    expect(mockConfirm).toHaveBeenCalledOnce()
    expect(mockGithubApiRequest).toHaveBeenCalledTimes(11)
  })

  it('returns the interactive selection cancellation without starting a scan', async () => {
    mockFetchListAllRepos.mockResolvedValue({
      ok: true,
      data: { results: [{ slug: 'repo-a' }, { slug: 'repo-b' }] },
    })
    mockSelect.mockResolvedValue('')

    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        interactive: true,
        repos: '',
      }),
    ).resolves.toEqual({
      ok: false,
      message: 'Canceled by user',
      cause: 'User chose to cancel the action',
    })
    expect(mockGithubApiRequest).not.toHaveBeenCalled()
  })

  it('continues after a user selects one repository from an interactive list', async () => {
    mockFetchListAllRepos.mockResolvedValue({
      ok: true,
      data: { results: [{ slug: 'repo-a' }, { slug: 'repo-b' }] },
    })
    mockSelect.mockResolvedValue('repo-b')
    mockGithubApiRequest.mockResolvedValue({
      ok: false,
      message: 'repository details unavailable',
    })

    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        interactive: true,
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('repo-b'),
    })
    expect(mockSelect).toHaveBeenCalledWith({
      message: 'Please select the repo to process:',
      choices: [
        {
          name: 'repo-a',
          value: 'repo-a',
          description: 'Create scan for the repo-a repo through GitHub',
        },
        {
          name: 'repo-b',
          value: 'repo-b',
          description: 'Create scan for the repo-b repo through GitHub',
        },
        {
          name: '(Exit)',
          value: '',
          description: 'Cancel this action and exit',
        },
      ],
    })
    expect(mockGithubApiRequest).toHaveBeenCalledOnce()
  })

  it('downloads supported manifests and creates a scan with the repository commit metadata', async () => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { packagejson: { pattern: 'package.json' } } },
    })
    mockGithubApiRequest.mockImplementation(async (url: string) => {
      if (url.endsWith('/repos/socketdev/repo-a')) {
        return {
          ok: true,
          data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
        }
      }
      if (url.includes('/git/trees/main')) {
        return {
          ok: true,
          data: {
            bodyText: JSON.stringify({
              tree: [
                { type: 'blob', path: 'nested/package.json' },
                { type: 'tree', path: 'nested' },
                { type: 'blob', path: 'README.md' },
              ],
            }),
          },
        }
      }
      if (url.includes('/contents/nested/package.json')) {
        return {
          ok: true,
          data: {
            bodyText: JSON.stringify({
              download_url: 'https://download.github.test/package.json',
            }),
          },
        }
      }
      if (url.includes('/commits?sha=main')) {
        return {
          ok: true,
          data: {
            bodyText: JSON.stringify([
              {
                sha: 'commit-sha',
                message: 'Add package manifest',
                commit: {
                  author: { name: 'Socket Author' },
                  committer: { name: 'Socket Author' },
                },
              },
            ]),
          },
        }
      }
      throw new Error(`Unexpected GitHub request: ${url}`)
    })
    mockApiFetch.mockResolvedValue(
      new Response('{"name":"repo-a"}', { status: 200 }),
    )

    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toEqual({ ok: true, data: undefined })

    expect(mockApiFetch).toHaveBeenCalledWith(
      'https://download.github.test/package.json',
      { backpressure: true },
    )
    expect(mockHandleCreateNewScan).toHaveBeenCalledWith(
      expect.objectContaining({
        branchName: 'main',
        commitHash: 'commit-sha',
        commitMessage: 'Add package manifest',
        committers: 'Socket Author',
        defaultBranch: true,
        orgSlug: 'socket-org',
        repoName: 'repo-a',
        targets: ['.'],
      }),
    )
    const scanRoot = mockHandleCreateNewScan.mock.calls[0]?.[0].cwd as string
    rmSync(scanRoot, { recursive: true, force: true })
  })

  it('reports malformed repository details and repositories without a default branch', async () => {
    mockGithubApiRequest.mockResolvedValueOnce({
      ok: true,
      data: { bodyText: '{invalid json' },
    })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('Invalid JSON response'),
    })

    mockGithubApiRequest.mockResolvedValueOnce({
      ok: true,
      data: { bodyText: JSON.stringify({ name: 'repo-a' }) },
    })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('Default Branch Not Found'),
    })
    expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
  })

  it('returns a GitHub tree error without downloading files or requesting commits', async () => {
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: false,
        message: 'branch tree unavailable',
        cause: 'GitHub returned 502',
      })

    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('branch tree unavailable'),
    })
    expect(mockGithubApiRequest).toHaveBeenCalledTimes(2)
    expect(mockApiFetch).not.toHaveBeenCalled()
  })

  it('skips empty repositories and reports malformed or unsuccessful tree responses', async () => {
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({ message: 'Git Repository is empty.' }),
        },
      })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'empty',
      }),
    ).resolves.toEqual({ ok: true, data: undefined })

    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({ ok: true, data: { bodyText: '{invalid json' } })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('Invalid JSON response'),
    })

    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({ message: 'Repository is unavailable' }),
        },
      })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('Unexpected error response'),
    })

    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ tree: {} }) },
      })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('was not a list'),
    })
  })

  it('skips unsupported files and reports when a repository has no supported manifests', async () => {
    mockFetchSupportedScanFileNames.mockResolvedValue({ ok: true, data: {} })
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            tree: [{ type: 'blob', path: 'README.md' }],
          }),
        },
      })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({ ok: false, message: 'All repos failed to scan' })
    expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
  })

  it('reports malformed download metadata and ordinary download failures', async () => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { packagejson: { pattern: 'package.json' } } },
    })
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            tree: [{ type: 'blob', path: 'package.json' }],
          }),
        },
      })
      .mockResolvedValueOnce({ ok: true, data: { bodyText: '{invalid json' } })
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({ ok: false, message: 'All repos failed to scan' })

    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            tree: [{ type: 'blob', path: 'package.json' }],
          }),
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            download_url: 'https://download.github.test/package.json',
          }),
        },
      })
    mockApiFetch.mockResolvedValueOnce(
      new Response('not found', { status: 404, statusText: 'Not Found' }),
    )
    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({ ok: false, message: 'All repos failed to scan' })
    expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
  })

  it('fails loudly when a manifest download hits a GitHub rate limit', async () => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { packagejson: { pattern: 'package.json' } } },
    })
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            tree: [{ type: 'blob', path: 'package.json' }],
          }),
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            download_url: 'https://download.github.test/package.json',
          }),
        },
      })
    const response = new Response('rate limited', {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0' },
    })
    const cancel = vi.spyOn(response.body!, 'cancel')
    mockApiFetch.mockResolvedValueOnce(response)

    await handleCreateGithubScan({
      ...baseGithubScanOptions,
      all: false,
      repos: 'repo-a',
      outputKind: 'text',
    })
    expect(process.exitCode).toBe(1)
    expect(mockLogger.fail).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(GITHUB_ERR_RATE_LIMIT),
    )
    expect(mockLogger.warn).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
    expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
  })

  it('returns a GitHub error when the manifest download URL request fails', async () => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { packagejson: { pattern: 'package.json' } } },
    })
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            tree: [{ type: 'blob', path: 'package.json' }],
          }),
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        message: 'manifest contents unavailable',
        cause: 'GitHub returned 404',
      })

    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
      cause: expect.stringContaining('manifest contents unavailable'),
    })
    expect(mockApiFetch).not.toHaveBeenCalled()
  })

  it('reports an empty manifest response body instead of creating a scan', async () => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { packagejson: { pattern: 'package.json' } } },
    })
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            tree: [{ type: 'blob', path: 'package.json' }],
          }),
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            download_url: 'https://download.github.test/package.json',
          }),
        },
      })
    mockApiFetch.mockResolvedValue(new Response(null, { status: 204 }))

    await expect(
      createScanFromGithub({
        ...baseGithubScanOptions,
        all: false,
        repos: 'repo-a',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'All repos failed to scan',
    })
    expect(mockLogger.fail).toHaveBeenCalledWith(
      expect.stringContaining('server response was empty'),
    )
    expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
  })

  it('reports an interrupted manifest download with its network cause', async () => {
    mockFetchSupportedScanFileNames.mockResolvedValue({
      ok: true,
      data: { npm: { packagejson: { pattern: 'package.json' } } },
    })
    mockGithubApiRequest
      .mockResolvedValueOnce({
        ok: true,
        data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            tree: [{ type: 'blob', path: 'nested/package.json' }],
          }),
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          bodyText: JSON.stringify({
            download_url: 'https://download.github.test/package.json',
          }),
        },
      })
    mockApiFetch.mockRejectedValue(
      Object.assign(new Error('connection dropped'), {
        cause: 'remote disconnected during transfer',
      }),
    )
    const tempRoot = mkdtempSync(
      path.join(os.tmpdir(), 'socket-github-download-test-'),
    )
    vi.spyOn(os, 'tmpdir').mockReturnValue(tempRoot)

    try {
      await expect(
        createScanFromGithub({
          ...baseGithubScanOptions,
          all: false,
          repos: 'repo-a',
        }),
      ).resolves.toMatchObject({
        ok: false,
        message: 'All repos failed to scan',
      })
      expect(mockLogger.fail).toHaveBeenCalledWith(
        'An error was thrown while trying to download a manifest file... url:',
        'https://download.github.test/package.json',
      )
      expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })

  it.each([false, true])(
    'reports a broken manifest transfer when unlink fails: %s',
    async unlinkFails => {
      mockFetchSupportedScanFileNames.mockResolvedValue({
        ok: true,
        data: { npm: { packagejson: { pattern: 'package.json' } } },
      })
      mockGithubApiRequest
        .mockResolvedValueOnce({
          ok: true,
          data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: {
            bodyText: JSON.stringify({
              tree: [{ type: 'blob', path: 'nested/package.json' }],
            }),
          },
        })
        .mockResolvedValueOnce({
          ok: true,
          data: {
            bodyText: JSON.stringify({
              download_url: 'https://download.github.test/package.json',
            }),
          },
        })
      const partial = '{"partial":'
      let interrupt!: () => void
      mockApiFetch.mockResolvedValue(
        new Response(
          // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Simulate an interrupted download.
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(partial))
              interrupt = () =>
                controller.error(new Error('connection interrupted'))
            },
          }),
        ),
      )
      const tempRoot = mkdtempSync(
        path.join(os.tmpdir(), 'socket-github-partial-download-test-'),
      )
      vi.spyOn(os, 'tmpdir').mockReturnValue(tempRoot)
      try {
        const scan = createScanFromGithub({
          ...baseGithubScanOptions,
          all: false,
          repos: 'repo-a',
        })
        // On Windows, the stream may open well after the first chunk arrives.
        const file = await vi.waitFor(async () => {
          const dir = readdirSync(tempRoot).find(name =>
            name.startsWith('repo-a'),
          )
          expect(dir).toBeDefined()
          const file = path.join(tempRoot, dir!, 'nested', 'package.json')
          expect(await fs.readFile(file, 'utf8')).toBe(partial)
          return file
        })
        const unlink = unlinkFails
          ? vi.spyOn(fs, 'unlink').mockRejectedValueOnce(new Error('file busy'))
          : undefined
        interrupt()
        await expect(scan).resolves.toMatchObject({
          ok: false,
          message: 'All repos failed to scan',
        })
        if (unlinkFails) {
          expect(unlink).toHaveBeenCalledWith(file)
          expect(mockLogger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Error deleting partial file'),
          )
        } else {
          expect(existsSync(file)).toBe(false)
        }
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    },
  )

  it.for([
    {
      scenario: 'an API error',
      response: {
        ok: false,
        message: 'commit listing unavailable',
        cause: 'GitHub returned 503',
      },
      expectedMessage: 'commit listing unavailable',
    },
    {
      scenario: 'malformed JSON',
      response: { ok: true, data: { bodyText: '{invalid json' } },
      expectedMessage: 'Invalid JSON response',
    },
    {
      scenario: 'a commit without a SHA',
      response: {
        ok: true,
        data: {
          bodyText: JSON.stringify([
            {
              commit: {
                author: { name: 'Author' },
                committer: { name: 'Committer' },
              },
              message: 'Add package manifest',
            },
          ]),
        },
      },
      expectedMessage: 'Missing commit SHA',
    },
    {
      scenario: 'a commit without a committer',
      response: {
        ok: true,
        data: {
          bodyText: JSON.stringify([
            {
              sha: 'commit-sha',
              commit: { author: {}, committer: {} },
              message: 'Add package manifest',
            },
          ]),
        },
      },
      expectedMessage: 'Missing committer',
    },
  ] as const)(
    'does not create a scan when latest commit metadata has $scenario',
    async ({ expectedMessage, response }) => {
      mockFetchSupportedScanFileNames.mockResolvedValue({
        ok: true,
        data: { npm: { packagejson: { pattern: 'package.json' } } },
      })
      mockGithubApiRequest.mockImplementation(async (url: string) => {
        if (url.endsWith('/repos/socketdev/repo-a')) {
          return {
            ok: true,
            data: { bodyText: JSON.stringify({ default_branch: 'main' }) },
          }
        }
        if (url.includes('/git/trees/main')) {
          return {
            ok: true,
            data: {
              bodyText: JSON.stringify({
                tree: [{ type: 'blob', path: 'package.json' }],
              }),
            },
          }
        }
        if (url.includes('/contents/package.json')) {
          return {
            ok: true,
            data: {
              bodyText: JSON.stringify({
                download_url: 'https://download.github.test/package.json',
              }),
            },
          }
        }
        if (url.includes('/commits?sha=main')) {
          return response
        }
        throw new Error(`Unexpected GitHub request: ${url}`)
      })
      mockApiFetch.mockResolvedValue(new Response('{"name":"repo-a"}'))
      const tempRoot = mkdtempSync(
        path.join(os.tmpdir(), 'socket-github-commit-test-'),
      )
      vi.spyOn(os, 'tmpdir').mockReturnValue(tempRoot)

      try {
        await expect(
          createScanFromGithub({
            ...baseGithubScanOptions,
            all: false,
            repos: 'repo-a',
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: 'All repos failed to scan',
          cause: expect.stringContaining(expectedMessage),
        })
        expect(mockHandleCreateNewScan).not.toHaveBeenCalled()
      } finally {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    },
  )
})

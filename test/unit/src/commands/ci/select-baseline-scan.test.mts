import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  findBaselineScan,
  selectBaselineScan,
  selectRepoHeadBaselineScan,
} from '../../../../../src/commands/ci/select-baseline-scan.mts'
import { fetchViewRepo } from '../../../../../src/commands/repository/fetch-view-repo.mts'
import { fetchOrgFullScanList } from '../../../../../src/commands/scan/fetch-list-scans.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'

vi.mock('../../../../../src/commands/scan/fetch-list-scans.mts', () => ({
  fetchOrgFullScanList: vi.fn(),
}))
vi.mock('../../../../../src/commands/repository/fetch-view-repo.mts', () => ({
  fetchViewRepo: vi.fn(),
}))
vi.mock('../../../../../src/utils/spawn.mts', () => ({
  spawn: vi.fn(),
}))

const scan = {
  api_url: null,
  created_at: '2026-01-01T00:00:00Z',
  html_report_url: 'https://socket.dev/report',
  id: 'scan-base',
  integration_repo_url: null,
  integration_type: null,
  organization_id: 'org-id',
  organization_slug: 'test-org',
  repo: 'test-repo',
  repository_id: 'repo-id',
  repository_slug: 'test-repo',
  updated_at: '2026-01-01T00:00:00Z',
  commit_hash: 'base-sha',
  branch: 'main',
}

describe('selectRepoHeadBaselineScan', () => {
  const config = {
    orgSlug: 'test-org',
    repo: 'test-repo',
    scanType: 'socket',
    workspace: 'web',
  }

  beforeEach(() => {
    vi.mocked(fetchViewRepo)
      .mockReset()
      .mockResolvedValue({
        ok: true,
        data: {
          default_branch: 'main',
          head_full_scan_id: 'head-pointer-for-another-type',
        },
      } as Awaited<ReturnType<typeof fetchViewRepo>>)
    vi.mocked(fetchOrgFullScanList).mockReset()
    vi.mocked(spawn).mockReset()
  })

  it('uses the latest persisted scan matching the default branch, workspace, and type', async () => {
    vi.mocked(fetchOrgFullScanList).mockResolvedValue({
      ok: true,
      data: {
        results: [
          { ...scan, id: 'temporary', tmp: true },
          { ...scan, id: 'another-scan-type', scan_type: 'socket_tier1' },
          { ...scan, id: 'another-workspace', workspace: 'api' },
          { ...scan, id: 'another-branch', branch: 'release' },
          { ...scan, id: 'current-head', commit_hash: 'later-sha' },
          scan,
        ],
      },
    } as Awaited<ReturnType<typeof fetchOrgFullScanList>>)

    await expect(selectRepoHeadBaselineScan(config)).resolves.toMatchObject({
      ok: true,
      data: { id: 'current-head' },
    })
    expect(fetchViewRepo).toHaveBeenCalledWith('test-org', 'test-repo', {
      workspace: 'web',
    })
    expect(fetchOrgFullScanList).toHaveBeenCalledWith(
      expect.objectContaining({
        ...config,
        branch: 'main',
        direction: 'desc',
        sort: 'created_at',
      }),
    )
    expect(spawn).not.toHaveBeenCalled()
  })

  it('gives first-scan guidance when the default branch has no matching scan', async () => {
    vi.mocked(fetchOrgFullScanList).mockResolvedValue({
      ok: true,
      data: { results: [] },
    })

    await expect(selectRepoHeadBaselineScan(config)).resolves.toMatchObject({
      ok: false,
      cause: expect.stringContaining('default branch (main)'),
    })
  })

  it('preserves the failure when the default branch scan listing is unavailable', async () => {
    const failure = {
      ok: false,
      code: 503,
      message: 'Scan listing unavailable',
    } as const
    vi.mocked(fetchOrgFullScanList).mockResolvedValue(failure)

    await expect(selectRepoHeadBaselineScan(config)).resolves.toEqual(failure)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('preserves API permission errors', async () => {
    const failure = {
      ok: false,
      code: 403,
      message: 'Permission denied',
    } as const
    vi.mocked(fetchViewRepo).mockResolvedValue(failure)

    await expect(selectRepoHeadBaselineScan(config)).resolves.toEqual(failure)
    expect(fetchOrgFullScanList).not.toHaveBeenCalled()
  })
})

describe('selectBaselineScan', () => {
  beforeEach(() => {
    vi.mocked(fetchOrgFullScanList).mockReset()
    vi.mocked(spawn).mockReset()
  })

  it('selects the exact commit when the scan list includes nearby scans', () => {
    expect(
      findBaselineScan(
        [{ ...scan, id: 'newer', commit_hash: 'newer-sha' }, scan],
        'base-sha',
      ),
    ).toEqual(scan)
  })

  it('uses the latest saved scan across branches for an explicit commit', async () => {
    vi.mocked(fetchOrgFullScanList).mockResolvedValue({
      ok: true,
      data: { results: [scan, { ...scan, id: 'older', branch: 'feature' }] },
    })
    await expect(
      selectBaselineScan({
        branch: '',
        commitHash: scan.commit_hash,
        orgSlug: 'test-org',
        repo: scan.repo,
      }),
    ).resolves.toEqual({ ok: true, data: scan })
    expect(fetchOrgFullScanList).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: '',
        sort: 'created_at',
        direction: 'desc',
      }),
    )
  })

  it('selects an exact commit scan from the matching repo and branch query', async () => {
    vi.mocked(fetchOrgFullScanList).mockResolvedValue({
      ok: true,
      data: { results: [scan] },
    })
    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'base-sha',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toEqual({ ok: true, data: scan })
    expect(fetchOrgFullScanList).toHaveBeenCalledWith(
      expect.objectContaining({
        branch: 'main',
        commitHash: 'base-sha',
        perPage: 100,
        repo: 'test-repo',
      }),
    )
  })

  it.each(['main', 'release'])(
    'selects the exact commit on %s before walking history',
    async branch => {
      const saved = { ...scan, branch }
      vi.mocked(fetchOrgFullScanList).mockImplementation(async query => ({
        ok: true,
        data: { results: query.branch === branch ? [saved] : [] },
      }))

      await expect(
        selectBaselineScan({
          branch: 'main',
          commitHash: 'base-sha',
          fallbackBranch: 'release',
          orgSlug: 'test-org',
          repo: 'test-repo',
          scanType: 'socket',
          workspace: 'web',
        }),
      ).resolves.toEqual({ ok: true, data: saved })

      const queries = vi
        .mocked(fetchOrgFullScanList)
        .mock.calls.map(({ 0: query }) => ({
          branch: query.branch,
          commitHash: query.commitHash,
          scanType: query.scanType,
          workspace: query.workspace,
        }))
      expect(queries).toEqual(
        (branch === 'main' ? ['main'] : ['main', 'release']).map(branch => ({
          branch,
          commitHash: 'base-sha',
          scanType: 'socket',
          workspace: 'web',
        })),
      )
      expect(spawn).not.toHaveBeenCalled()
    },
  )

  it('uses the nearest scanned ancestor even when it is on the fallback branch', async () => {
    const saved = { ...scan, branch: 'release', commit_hash: 'parent-1' }
    vi.mocked(spawn)
      .mockResolvedValueOnce({ stdout: 'base-sha' } as never)
      .mockResolvedValueOnce({
        stdout: 'base-sha\nparent-1\nparent-2',
      } as never)
    vi.mocked(fetchOrgFullScanList).mockImplementation(async query => ({
      ok: true,
      data: {
        results:
          query.branch === saved.branch &&
          query.commitHash === saved.commit_hash
            ? [saved]
            : [],
      },
    }))

    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'base-sha',
        fallbackBranch: 'release',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toEqual({ ok: true, data: saved })
    expect(fetchOrgFullScanList).toHaveBeenCalledTimes(4)
  })

  it('surfaces API errors before trying the fallback branch', async () => {
    const failure = {
      ok: false,
      code: 403,
      message: 'Permission denied',
    } as const
    vi.mocked(fetchOrgFullScanList).mockResolvedValue(failure)

    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'base-sha',
        fallbackBranch: 'release',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toEqual(failure)
    expect(fetchOrgFullScanList).toHaveBeenCalledTimes(1)
  })

  it('fails without a commit SHA', async () => {
    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: '',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toMatchObject({ ok: false })
    expect(fetchOrgFullScanList).not.toHaveBeenCalled()
  })

  it('fails closed when the base is a root commit without a scan', async () => {
    vi.mocked(spawn).mockResolvedValue({ stdout: 'unknown-sha' } as never)
    vi.mocked(fetchOrgFullScanList).mockResolvedValue({
      ok: true,
      data: { results: [scan] },
    })
    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'unknown-sha',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'No matching PR scan baseline found',
    })
  })

  it('asks for base history when the checkout cannot resolve the base commit', async () => {
    vi.mocked(fetchOrgFullScanList).mockResolvedValueOnce({
      ok: true,
      data: { results: [] },
    })
    vi.mocked(spawn).mockRejectedValueOnce(new Error('missing object'))
    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'base-sha',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Cannot read PR base commit history',
      cause: expect.stringContaining('Fetch the base commit base-sha'),
    })
    expect(fetchOrgFullScanList).toHaveBeenCalledTimes(1)
  })

  it('uses the nearest scanned first-parent ancestor when the exact commit is unscanned', async () => {
    vi.mocked(spawn)
      .mockResolvedValueOnce({ stdout: 'head-sha' } as never)
      .mockResolvedValueOnce({
        stdout: 'head-sha\nparent-1\nparent-2',
      } as never)
    vi.mocked(fetchOrgFullScanList)
      .mockResolvedValueOnce({ ok: true, data: { results: [] } })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          results: [
            { ...scan, id: 'parent-2-scan', commit_hash: 'parent-2' },
            { ...scan, id: 'parent-1-scan', commit_hash: 'parent-1' },
          ],
        },
      })

    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'head-sha',
        orgSlug: 'test-org',
        repo: 'test-repo',
        scanType: 'socket_tier1',
        workspace: 'team',
      }),
    ).resolves.toEqual({
      ok: true,
      data: { ...scan, id: 'parent-1-scan', commit_hash: 'parent-1' },
    })
    expect(fetchOrgFullScanList).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        branch: 'main',
        commitHash: 'parent-1',
        workspace: 'team',
        scanType: 'socket_tier1',
      }),
    )
    expect(spawn).toHaveBeenCalledWith(
      'git',
      [
        'rev-list',
        '--first-parent',
        '--max-count=100',
        '--end-of-options',
        'head-sha',
      ],
      { cwd: process.cwd() },
    )
  })

  it('skips temporary and unusable scans when selecting a baseline', async () => {
    vi.mocked(spawn)
      .mockResolvedValueOnce({ stdout: 'head-sha' } as never)
      .mockResolvedValueOnce({ stdout: 'head-sha\nparent-sha' } as never)
    vi.mocked(fetchOrgFullScanList)
      .mockResolvedValueOnce({
        ok: true,
        data: {
          results: [
            { ...scan, id: 'temporary', commit_hash: 'head-sha', tmp: true },
            { ...scan, id: '', commit_hash: 'head-sha' },
          ],
        },
      } as never)
      .mockResolvedValueOnce({
        ok: true,
        data: {
          results: [
            { ...scan, id: 'persisted-parent', commit_hash: 'parent-sha' },
          ],
        },
      })

    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'head-sha',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toMatchObject({ ok: true, data: { id: 'persisted-parent' } })
  })

  it('preserves scan-list API failures during ancestor lookup', async () => {
    vi.mocked(spawn)
      .mockResolvedValueOnce({ stdout: 'head-sha' } as never)
      .mockResolvedValueOnce({ stdout: 'head-sha\nparent-sha' } as never)
    vi.mocked(fetchOrgFullScanList)
      .mockResolvedValueOnce({ ok: true, data: { results: [] } })
      .mockResolvedValueOnce({
        ok: false,
        message: 'Cannot list scans',
        cause: 'API unavailable',
      })

    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'head-sha',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Cannot list scans',
      cause: 'API unavailable',
    })
  })

  it('fails instead of following a repeated scan-list page', async () => {
    vi.mocked(fetchOrgFullScanList).mockResolvedValue({
      ok: true,
      data: {
        results: Array.from({ length: 100 }, (_, index) => ({
          ...scan,
          id: `temporary-${index}`,
          commit_hash: 'base-sha',
          tmp: true,
        })),
        nextPage: 1,
      },
    } as never)

    await expect(
      selectBaselineScan({
        branch: 'main',
        commitHash: 'base-sha',
        orgSlug: 'test-org',
        repo: 'test-repo',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Cannot select PR scan baseline',
      cause: expect.stringContaining('did not advance'),
    })
    expect(spawn).not.toHaveBeenCalled()
  })
})

it('stops a scan search when a full page keeps advertising another page', async () => {
  const results = Array(100).fill({ ...scan, commit_hash: 'unrelated' })
  vi.mocked(fetchOrgFullScanList).mockImplementation(async ({ page }) => ({
    ok: true,
    data: { results, nextPage: Number(page) + 1 },
  }))
  await expect(
    selectBaselineScan({
      orgSlug: 'test-org',
      repo: 'test-repo',
      branch: 'main',
      commitHash: 'base-sha',
    }),
  ).resolves.toMatchObject({
    ok: false,
    cause: expect.stringContaining('exceeded 100 pages'),
  })
})

it.each([
  { resolved: '', history: '' },
  { resolved: 'base-sha', history: 'unrelated-sha' },
])(
  'rejects inconsistent local history for $resolved',
  async ({ history, resolved }) => {
    vi.mocked(fetchOrgFullScanList).mockResolvedValue({
      ok: true,
      data: { results: [] },
    })
    vi.mocked(spawn)
      .mockReset()
      .mockResolvedValueOnce({ stdout: resolved } as never)
      .mockResolvedValueOnce({ stdout: history } as never)
    await expect(
      selectBaselineScan({
        orgSlug: 'org',
        repo: 'repo',
        branch: 'main',
        commitHash: 'base-sha',
      }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Cannot read PR base commit history',
    })
  },
)

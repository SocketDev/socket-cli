import { HTTP_STATUS_NOT_FOUND } from '../../constants.mts'
import { debugFn } from '../../utils/debug.mts'
import { spawn } from '../../utils/spawn.mts'
import { fetchViewRepo } from '../repository/fetch-view-repo.mts'
import { fetchOrgFullScanList } from '../scan/fetch-list-scans.mts'

import type { CResult } from '../../types.mts'
import type { FullScanItem } from '@socketsecurity/sdk'

export type SelectBaselineScanConfig = {
  branch: string
  commitHash: string
  orgSlug: string
  repo: string
  scanType?: string | undefined
  workspace?: string | undefined
}

export type BaselineStrategy = 'pr-base' | 'repo-head'

const ANCESTOR_WALK_MAX_DEPTH = 100
const SCAN_LOOKUP_PAGE_SIZE = 100
const SCAN_LOOKUP_MAX_PAGES = 100

function isUsableScan(scan: FullScanItem, scanType?: string): boolean {
  return Boolean(
    typeof scan.id === 'string' &&
      scan.id &&
      !(scan as FullScanItem & { tmp?: boolean }).tmp &&
      // Some older responses omit the type. Trust the query in that case.
      (!scanType || !scan.scan_type || scan.scan_type === scanType),
  )
}

function getNextScanPage(
  nextPage: number | null | undefined,
  currentPage: number,
  resultCount: number,
): CResult<number | undefined> {
  if (
    resultCount < SCAN_LOOKUP_PAGE_SIZE ||
    nextPage === undefined ||
    nextPage === null ||
    nextPage === 0
  ) {
    return { ok: true, data: undefined }
  }
  if (!Number.isSafeInteger(nextPage) || nextPage <= currentPage) {
    return {
      ok: false,
      message: 'Cannot select PR scan baseline',
      cause: `Full-scan listing did not advance to a new page (nextPage=${String(nextPage)}).`,
    }
  }
  return { ok: true, data: nextPage }
}

export function findBaselineScan(
  scans: FullScanItem[],
  commitHash: string,
  scanType?: string,
): FullScanItem | undefined {
  return scans.find(
    scan => scan.commit_hash === commitHash && isUsableScan(scan, scanType),
  )
}

async function firstParentCommits(
  commitHash: string,
  cwd = process.cwd(),
): Promise<string[]> {
  const resolved = await spawn(
    'git',
    ['rev-parse', '--verify', '--end-of-options', `${commitHash}^{commit}`],
    { cwd },
  )
  const expectedCommit = resolved.stdout.trim()
  if (!expectedCommit) {
    throw new Error('Empty git rev-parse result')
  }
  const result = await spawn(
    'git',
    [
      'rev-list',
      '--first-parent',
      `--max-count=${ANCESTOR_WALK_MAX_DEPTH}`,
      '--end-of-options',
      expectedCommit,
    ],
    { cwd },
  )
  const commits = result.stdout
    .split(/\r?\n/u)
    .map(commit => commit.trim())
    .filter(Boolean)
  if (commits[0] !== expectedCommit) {
    throw new Error('Unexpected git rev-list result')
  }
  return commits
}

async function findListedBaselineScan({
  branch,
  commitHash,
  orgSlug,
  repo,
  scanType,
  workspace,
}: Omit<SelectBaselineScanConfig, 'commitHash'> & {
  commitHash?: string | undefined
}): Promise<CResult<FullScanItem | undefined>> {
  let page = 1
  for (let pageCount = 0; pageCount < SCAN_LOOKUP_MAX_PAGES; pageCount += 1) {
    // eslint-disable-next-line no-await-in-loop -- Pagination must consume one page at a time.
    const scansCResult = await fetchOrgFullScanList({
      branch,
      commitHash,
      direction: 'desc',
      from_time: '',
      orgSlug,
      page,
      perPage: SCAN_LOOKUP_PAGE_SIZE,
      repo,
      scanType,
      sort: 'created_at',
      ...(workspace ? { workspace } : {}),
    })
    if (!scansCResult.ok) {
      return scansCResult
    }
    const { nextPage, results } = scansCResult.data
    const scan = commitHash
      ? findBaselineScan(results, commitHash, scanType)
      : results.find(
          scan =>
            (!scan.branch || scan.branch === branch) &&
            (!workspace || !scan.workspace || scan.workspace === workspace) &&
            isUsableScan(scan, scanType),
        )
    if (scan) {
      return { ok: true, data: scan }
    }
    const nextPageCResult = getNextScanPage(nextPage, page, results.length)
    if (!nextPageCResult.ok) {
      return nextPageCResult
    }
    if (nextPageCResult.data === undefined) {
      break
    }
    page = nextPageCResult.data
    if (pageCount === SCAN_LOOKUP_MAX_PAGES - 1) {
      return {
        ok: false,
        message: 'Cannot select PR scan baseline',
        cause: `Full-scan listing exceeded ${SCAN_LOOKUP_MAX_PAGES} pages while searching for ${commitHash ? `commit ${commitHash}` : `the head of ${repo}/${branch}`}.`,
      }
    }
  }
  return { ok: true, data: undefined }
}

export async function selectRepoHeadBaselineScan(
  config: Omit<SelectBaselineScanConfig, 'branch' | 'commitHash'>,
): Promise<CResult<FullScanItem>> {
  const repository = await fetchViewRepo(config.orgSlug, config.repo, {
    workspace: config.workspace,
  })
  if (!repository.ok && repository.code !== HTTP_STATUS_NOT_FOUND) {
    return repository
  }
  const branch = repository.ok ? repository.data.default_branch : undefined
  if (branch) {
    const scan = await findListedBaselineScan({ ...config, branch })
    if (!scan.ok) {
      return scan
    }
    if (scan.data) {
      return { ok: true, data: scan.data }
    }
  }
  return {
    ok: false,
    message: 'No matching repository head scan found',
    cause: `Run a scan with the same scan type and workspace on the Socket repository's default branch (${branch ?? 'not configured'}) for ${config.repo}, or pass --base-scan-id.`,
  }
}

export async function selectBaselineScan(
  config: SelectBaselineScanConfig & { fallbackBranch?: string | undefined },
): Promise<CResult<FullScanItem>> {
  const { branch, commitHash, fallbackBranch, repo } = config
  if (!commitHash) {
    return {
      ok: false,
      message: 'Cannot select PR scan baseline',
      cause: 'The CI checkout does not provide a commit SHA.',
    }
  }
  async function findForCommit(sha: string) {
    const result = await findListedBaselineScan({ ...config, commitHash: sha })
    if (
      !result.ok ||
      result.data ||
      !branch ||
      !fallbackBranch ||
      fallbackBranch === branch
    ) {
      return result
    }
    return await findListedBaselineScan({
      ...config,
      branch: fallbackBranch,
      commitHash: sha,
    })
  }

  const exact = await findForCommit(commitHash)
  if (!exact.ok) {
    return exact
  }
  if (exact.data) {
    return { ok: true, data: exact.data }
  }
  let history: string[]
  try {
    history = await firstParentCommits(commitHash)
  } catch (error) {
    debugFn(
      'debug',
      `Unable to walk first-parent history from ${commitHash}`,
      error,
    )
    return {
      ok: false,
      message: 'Cannot read PR base commit history',
      cause: `Fetch the base commit ${commitHash} and its first-parent history into the CI checkout before retrying.`,
    }
  }
  for (const [index, ancestor] of history.slice(1).entries()) {
    // eslint-disable-next-line no-await-in-loop -- Query nearest first and stop once a baseline is found.
    const result = await findForCommit(ancestor)
    if (!result.ok) {
      return result
    }
    if (result.data) {
      console.error(
        `No scan exists for PR base commit ${commitHash}; using its scanned first-parent ancestor ${ancestor} as the baseline (${index + 1} commit(s) earlier). The diff is wider than the PR base.`,
      )
      return { ok: true, data: result.data }
    }
  }
  const branchScope = branch ? `${repo}/${branch}` : repo
  const scope =
    branch && fallbackBranch && fallbackBranch !== branch
      ? `${branchScope} or ${repo}/${fallbackBranch}`
      : branchScope
  return {
    ok: false,
    message: 'No matching PR scan baseline found',
    cause: `No scan exists for commit ${commitHash} or a scanned first-parent ancestor within ${ANCESTOR_WALK_MAX_DEPTH} commits on ${scope}. Scan the base commit or pass --base-scan-id.`,
  }
}

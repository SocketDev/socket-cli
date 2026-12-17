import {
  CACHED_POLL_INITIAL_DELAY_MS,
  CACHED_POLL_MAX_DELAY_MS,
  CACHED_POLL_TIMEOUT_MS,
} from './fetch-scan.mts'
import { queryApiSafeTextWithStatus, sendApiRequest } from '../../utils/api.mts'
import { logger } from '../../utils/logger.mts'

import type { CResult } from '../../types.mts'
import type { SocketSdkData } from '@socketsecurity/sdk'

type ExistingDiffScan = Extract<
  SocketSdkData<'GetOrgDiffScan'>,
  { before: { id: string } }
>

type ApiDiffArtifacts = ExistingDiffScan['artifacts']
type ApiDiffArtifact = ApiDiffArtifacts['added'][number]

export type DiffAlert = NonNullable<ApiDiffArtifact['alerts']>[number]
export type DiffArtifact = ApiDiffArtifact & { existingAlerts?: DiffAlert[] }

export type DiffScanData = {
  incomplete?: boolean | undefined
  diff_scan: {
    id: string
    incomplete?: boolean | undefined
    before_full_scan: ExistingDiffScan['before']
    after_full_scan: ExistingDiffScan['after']
    html_url: string | null
    artifacts: ApiDiffArtifacts & {
      added: DiffArtifact[]
      updated: DiffArtifact[]
    }
  }
}

type CreateDiffScanData = { diff_scan: { id: string } }

const HTTP_STATUS_ACCEPTED = 202

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

export async function fetchDiffScan({
  externalHref,
  id1,
  id2,
  orgSlug,
}: {
  externalHref?: string | undefined
  id1: string
  id2: string
  orgSlug: string
}): Promise<CResult<DiffScanData>> {
  logger.info('Scan ID 1:', id1)
  logger.info('Scan ID 2:', id2)
  logger.info('Note: this request may take some time if the scans are big')

  const createQuery = new URLSearchParams({
    before: id1,
    after: id2,
    on_duplicate: 'update',
  })
  const createResult = await sendApiRequest<CreateDiffScanData>(
    `orgs/${encodeURIComponent(orgSlug)}/diff-scans/from-ids?${createQuery}`,
    {
      method: 'POST',
      ...(externalHref ? { body: { external_href: externalHref } } : {}),
      description: 'a scan diff creation',
    },
  )
  if (!createResult.ok) {
    return createResult
  }

  const diffScanId = createResult.data.diff_scan.id
  const path = `orgs/${encodeURIComponent(orgSlug)}/diff-scans/${encodeURIComponent(diffScanId)}?cached=true`
  const deadline = Date.now() + CACHED_POLL_TIMEOUT_MS
  let delayMs = CACHED_POLL_INITIAL_DELAY_MS

  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const result = await queryApiSafeTextWithStatus(path, 'a scan diff')
    if (!result.ok) {
      return result
    }
    if (result.data.status !== HTTP_STATUS_ACCEPTED) {
      try {
        return {
          ok: true,
          data: JSON.parse(result.data.text) as DiffScanData,
        }
      } catch {
        return {
          ok: false,
          message: 'Server returned invalid JSON',
          cause: `Unexpected error parsing response JSON (path: ${path})`,
        }
      }
    }
    if (Date.now() >= deadline) {
      return {
        ok: false,
        message: 'Diff scan results not ready',
        cause: `The Socket API is still computing this diff scan after ${CACHED_POLL_TIMEOUT_MS / 60_000} minutes (path: ${path}). Retry in a few minutes — the server keeps computing in the background.`,
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(delayMs)
    delayMs = Math.min(delayMs * 2, CACHED_POLL_MAX_DELAY_MS)
  }
}

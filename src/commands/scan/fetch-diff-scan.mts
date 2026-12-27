import {
  CACHED_POLL_INITIAL_DELAY_MS,
  CACHED_POLL_MAX_DELAY_MS,
  CACHED_POLL_TIMEOUT_MS,
} from './fetch-scan.mts'
import {
  isInvalidFactsMarker,
  warnInvalidFacts,
} from './invalid-facts-marker.mts'
import { reportUrl } from './report-url.mts'
import { queryApiSafeTextWithStatus, sendApiRequest } from '../../utils/api.mts'
import { logger } from '../../utils/logger.mts'
import { isRecord } from '../../utils/objects.mts'

import type { CResult } from '../../types.mts'
import type { ApiTextResult } from '../../utils/api.mts'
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
    id?: string | undefined
    source?: 'legacy' | undefined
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

const HTTP_STATUS_ACCEPTED = 202
const HTTP_STATUS_NO_CONTENT = 204
const DIFF_POLL_TIMEOUT_MS = 3 * CACHED_POLL_TIMEOUT_MS
const RETRYABLE_POLL_STATUSES = new Set([408, 502, 503, 504])
// A full-scans:list token may be allowed to compare scans even when it cannot
// create or read a persisted diff. The legacy endpoint checks access itself.
const LEGACY_FALLBACK_STATUSES = new Set([403, 404, 405, 410, 501])

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function parseDiffResponse(text: string, path: string): CResult<unknown> {
  try {
    return { ok: true, data: JSON.parse(text) }
  } catch {
    return {
      ok: false,
      message: 'Server returned invalid JSON',
      cause: `Unexpected error parsing response JSON (path: ${path})`,
    }
  }
}

function getHttpStatus(result: { data?: unknown }): number {
  const code = isRecord(result.data) ? result.data['code'] : undefined
  return typeof code === 'number' ? code : 0
}

async function pollDiffText(
  path: string,
  description: string,
): Promise<CResult<ApiTextResult>> {
  const deadline = Date.now() + DIFF_POLL_TIMEOUT_MS
  const signal = AbortSignal.timeout(DIFF_POLL_TIMEOUT_MS)
  let delayMs = CACHED_POLL_INITIAL_DELAY_MS
  let lastPoll: Extract<CResult<ApiTextResult>, { ok: false }> | undefined

  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const result = await queryApiSafeTextWithStatus(
      path,
      description,
      undefined,
      signal,
    )
    if (!result.ok) {
      const status = getHttpStatus(result)
      if (
        !RETRYABLE_POLL_STATUSES.has(status) &&
        result.message !== 'API request failed'
      ) {
        return result
      }
      lastPoll = result
    } else if (result.data.status !== HTTP_STATUS_ACCEPTED) {
      return result
    }
    if (signal.aborted || deadline - Date.now() <= delayMs) {
      return {
        ok: false,
        message: 'Diff scan results not ready',
        cause: `The diff scan did not finish within the ${DIFF_POLL_TIMEOUT_MS / 60_000}-minute polling window (path: ${path}). Retry in a few minutes. The server keeps computing in the background.${lastPoll?.cause ? ` Last polling error: ${lastPoll.cause}` : ''}`,
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(delayMs)
    delayMs = Math.min(delayMs * 2, CACHED_POLL_MAX_DELAY_MS)
  }
}

async function fetchLegacyDiff(
  orgPath: string,
  baseScanId: string,
  headScanId: string,
): Promise<CResult<DiffScanData>> {
  logger.info(
    'Using the legacy scan comparison. Persisted diff comments are unavailable.',
  )
  // This deprecated endpoint names the query sides differently from diff creation.
  const query = new URLSearchParams({
    before: headScanId,
    after: baseScanId,
    include_license_details: 'false',
  })
  const path = `${orgPath}/full-scans/diff?${query}`
  const result = await pollDiffText(path, 'a legacy scan diff')
  if (!result.ok) {
    return result
  }
  const parsed = parseDiffResponse(result.data.text, path)
  if (!parsed.ok) {
    return parsed
  }
  const payload = isRecord(parsed.data) ? parsed.data : undefined
  const legacy = payload as Partial<ExistingDiffScan> | undefined
  return {
    ok: true,
    data: {
      incomplete:
        payload?.['incomplete'] === true ||
        legacy?.before?.id !== baseScanId ||
        legacy.after?.id !== headScanId,
      diff_scan: {
        source: 'legacy',
        before_full_scan: legacy?.before as ExistingDiffScan['before'],
        after_full_scan: legacy?.after as ExistingDiffScan['after'],
        html_url:
          typeof legacy?.diff_report_url === 'string'
            ? legacy.diff_report_url
            : null,
        artifacts: legacy?.artifacts as ExistingDiffScan['artifacts'],
      },
    },
  }
}

export async function fetchDiffScan(
  options: Parameters<typeof fetchDiffScanResult>[0],
): Promise<CResult<DiffScanData>> {
  const result = await fetchDiffScanResult(options)
  if (!result.ok) {
    return result
  }
  const diff = result.data?.diff_scan
  if (
    diff &&
    ((diff.before_full_scan?.id && diff.before_full_scan.id !== options.id1) ||
      (diff.after_full_scan?.id && diff.after_full_scan.id !== options.id2))
  ) {
    return {
      ok: false,
      message: 'The comparison is for a different pair of scans.',
    }
  }
  const artifacts = diff?.artifacts
  if (!artifacts) {
    return result
  }

  let invalidFacts = false
  for (const bucket of [
    'added',
    'updated',
    'removed',
    'replaced',
    'unchanged',
  ] as const) {
    const entries = artifacts[bucket]
    if (Array.isArray(entries) && entries.some(isInvalidFactsMarker)) {
      artifacts[bucket] = entries.filter(
        artifact => !isInvalidFactsMarker(artifact),
      )
      invalidFacts = true
    }
  }
  if (invalidFacts) {
    warnInvalidFacts()
  }
  return result
}

async function fetchDiffScanResult({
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
  const orgPath = `orgs/${encodeURIComponent(orgSlug)}`
  const createResult = await sendApiRequest<unknown>(
    `${orgPath}/diff-scans/from-ids?${createQuery}`,
    {
      method: 'POST',
      ...(externalHref ? { body: { external_href: externalHref } } : {}),
      description: 'a scan diff creation',
    },
  )
  if (!createResult.ok) {
    if (LEGACY_FALLBACK_STATUSES.has(getHttpStatus(createResult))) {
      return await fetchLegacyDiff(orgPath, id1, id2)
    }
    return createResult
  }

  const created = createResult.data as Partial<DiffScanData> | undefined
  if (created?.incomplete === true || created?.diff_scan?.incomplete === true) {
    return { ok: true, data: created as DiffScanData }
  }
  const initial = created?.diff_scan
  const diffScanId = initial?.id
  if (!initial || typeof diffScanId !== 'string' || !diffScanId) {
    return { ok: true, data: created as DiffScanData }
  }
  const path = `${orgPath}/diff-scans/${encodeURIComponent(diffScanId)}?cached=true`
  const result = await pollDiffText(path, 'a scan diff')
  if (!result.ok) {
    return LEGACY_FALLBACK_STATUSES.has(getHttpStatus(result))
      ? await fetchLegacyDiff(orgPath, id1, id2)
      : result
  }
  if (result.data.status === HTTP_STATUS_NO_CONTENT) {
    return await fetchLegacyDiff(orgPath, id1, id2)
  }
  const parsed = parseDiffResponse(result.data.text, path)
  if (!parsed.ok) {
    return parsed
  }
  const data = parsed.data as DiffScanData
  const diff = data?.diff_scan
  if (diff?.id && diff.id !== diffScanId) {
    return { ok: false, message: 'The server returned a different comparison.' }
  }
  if (isRecord(diff)) {
    diff.id ??= diffScanId
    // Polling can omit links sent when the comparison was created.
    if (!reportUrl(diff.html_url) && reportUrl(initial.html_url)) {
      diff.html_url = initial.html_url
    }
    for (const key of ['before_full_scan', 'after_full_scan'] as const) {
      const scan = diff[key]
      const original = initial[key]
      if (
        scan?.id &&
        scan.id === original?.id &&
        !reportUrl(scan.html_url) &&
        reportUrl(original.html_url)
      ) {
        scan.html_url = original.html_url
      }
    }
  }
  return { ok: true, data }
}

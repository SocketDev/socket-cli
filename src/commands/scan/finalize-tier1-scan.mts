import { setTimeout } from 'node:timers/promises'

import { sendApiRequest } from '../../utils/api.mts'
import { isRecord } from '../../utils/objects.mts'

import type { CResult } from '../../types.mts'

const RETRYABLE_CODES = new Set<number | string>([
  408,
  500,
  502,
  503,
  504,
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
])
const RETRY_DELAYS_MS = [250, 500]

export type FinalizeTier1ScanOptions = {
  tier1_reachability_scan_id: string
  report_run_id: string | null
}

/**
 * Finalize a full application reachability scan (formerly known as "tier 1";
 * the wire endpoint and request fields below retain the legacy tier1 name as
 * a backend contract).
 *  - Associates the reachability scan metadata with the full scan
 *    (or with `null` when called from a standalone reachability flow that
 *    has no full scan to bind to).
 *  - Transitions the reachability scan to its DONE terminal state.
 */
export async function finalizeTier1Scan(
  tier1ReachabilityScanId: string,
  scanId: string | null,
): Promise<CResult<unknown>> {
  const options = {
    method: 'POST',
    body: {
      tier1_reachability_scan_id: tier1ReachabilityScanId,
      report_run_id: scanId,
    },
  } satisfies Parameters<typeof sendApiRequest>[1]

  // Retrying writes the same report ID to the same reachability scan.
  let result = await sendApiRequest('tier1-reachability-scan/finalize', options)
  for (const delay of RETRY_DELAYS_MS) {
    if (result.ok) {
      break
    }
    const code = isRecord(result.data) ? result.data['code'] : undefined
    if (
      (typeof code !== 'number' && typeof code !== 'string') ||
      !RETRYABLE_CODES.has(code)
    ) {
      break
    }
    // eslint-disable-next-line no-await-in-loop
    await setTimeout(delay)
    // eslint-disable-next-line no-await-in-loop
    result = await sendApiRequest('tier1-reachability-scan/finalize', options)
  }
  return result
}

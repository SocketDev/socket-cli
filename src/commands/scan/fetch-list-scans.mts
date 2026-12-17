import { handleApiCall } from '../../utils/api.mts'
import { setupSdk } from '../../utils/sdk.mts'

import type { CResult } from '../../types.mts'
import type { SetupSdkOptions } from '../../utils/sdk.mts'
import type { FullScanListResult } from '@socketsecurity/sdk'

export type FetchOrgFullScanListConfig = {
  branch: string
  commitHash?: string | undefined
  direction: string
  from_time: string
  orgSlug: string
  page: number
  perPage: number
  repo: string
  scanType?: string | undefined
  sort: string
  workspace?: string | undefined
}

export type FetchOrgFullScanListOptions = {
  sdkOpts?: SetupSdkOptions | undefined
}

export async function fetchOrgFullScanList(
  config: FetchOrgFullScanListConfig,
  options?: FetchOrgFullScanListOptions | undefined,
): Promise<CResult<FullScanListResult['data']>> {
  const { sdkOpts } = {
    __proto__: null,
    ...options,
  } as FetchOrgFullScanListOptions

  const sockSdkCResult = await setupSdk(sdkOpts)
  if (!sockSdkCResult.ok) {
    return sockSdkCResult
  }
  const sockSdk = sockSdkCResult.data

  const {
    branch,
    commitHash,
    direction,
    from_time,
    orgSlug,
    page,
    perPage,
    repo,
    scanType,
    sort,
    workspace,
  } = {
    __proto__: null,
    ...config,
  } as FetchOrgFullScanListConfig

  return await handleApiCall(
    sockSdk.listFullScans(orgSlug, {
      ...(branch ? { branch } : {}),
      ...(commitHash ? { commit_hash: commitHash } : {}),
      ...(repo ? { repo } : {}),
      ...(scanType ? { scan_type: scanType } : {}),
      ...(workspace ? { workspace } : {}),
      ...(sort ? { sort: sort as 'name' | 'created_at' } : {}),
      ...(direction ? { direction: direction as 'asc' | 'desc' } : {}),
      from: from_time,
      page,
      per_page: perPage,
    }),
    { description: 'list of scans' },
  )
}

import { handleApiCall } from '../../utils/api.mts'
import { setupSdk } from '../../utils/sdk.mts'

import type { CResult } from '../../types.mts'
import type { SetupSdkOptions } from '../../utils/sdk.mts'
import type { FullScanResult } from '@socketsecurity/sdk'

export type FetchScanMetadataOptions = {
  sdkOpts?: SetupSdkOptions | undefined
}

export async function fetchScanMetadata(
  orgSlug: string,
  scanId: string,
  options?: FetchScanMetadataOptions | undefined,
): Promise<CResult<FullScanResult['data']>> {
  const { sdkOpts } = {
    __proto__: null,
    ...options,
  } as FetchScanMetadataOptions

  const sockSdkCResult = await setupSdk(sdkOpts)
  if (!sockSdkCResult.ok) {
    return sockSdkCResult
  }
  const sockSdk = sockSdkCResult.data

  const result = await handleApiCall(
    sockSdk.getFullScanMetadata(orgSlug, scanId),
    {
      description: 'meta data for a full scan',
    },
  )
  if (result.ok && result.data.id && result.data.id !== scanId) {
    return {
      ok: false,
      message: 'The server returned metadata for a different scan.',
    }
  }
  return result
}

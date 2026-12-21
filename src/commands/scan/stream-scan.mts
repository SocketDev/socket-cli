import { handleApiCall } from '../../utils/api.mts'
import { logger } from '../../utils/logger.mts'
import { setupSdk } from '../../utils/sdk.mts'

import type { CResult } from '../../types.mts'
import type { SetupSdkOptions } from '../../utils/sdk.mts'
import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

export type StreamScanOptions = {
  file?: string | undefined
  sdkOpts?: SetupSdkOptions | undefined
}

export async function streamScan(
  orgSlug: string,
  scanId: string,
  options?: StreamScanOptions | undefined,
): Promise<CResult<SocketSdkSuccessResult<'getOrgFullScan'>['data']>> {
  const { file, sdkOpts } = {
    __proto__: null,
    ...options,
  } as StreamScanOptions
  const sockSdkCResult = await setupSdk(sdkOpts)
  if (!sockSdkCResult.ok) {
    return sockSdkCResult
  }
  const sockSdk = sockSdkCResult.data

  if (file && file !== '-') {
    logger.info('Requesting data from API...')
  }

  // Note: this will write to stdout or target file. It's not a noop
  return await handleApiCall(
    sockSdk.streamFullScan(orgSlug, scanId, {
      output: file && file !== '-' ? file : true,
    }),
    { description: 'a scan', silence: !file || file === '-' },
  )
}

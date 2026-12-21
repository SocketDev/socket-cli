import { filterBySupportedScanFiles } from '../../utils/glob.mts'

import type { ReachabilityOptions } from './perform-reachability-analysis.mts'
import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

export function selectReachabilityInputs(
  filepaths: string[],
  supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data'],
  options: Pick<ReachabilityOptions, 'reachUseOnlyPregeneratedSboms'>,
): string[] {
  if (!options.reachUseOnlyPregeneratedSboms) {
    return filepaths
  }
  return filterBySupportedScanFiles(filepaths, {
    cdx: supportedFiles['cdx'] ?? {},
    socket: supportedFiles['socket'] ?? {},
    spdx: supportedFiles['spdx'] ?? {},
  })
}

import { isReachabilityReportPath } from '../../utils/coana.mts'
import { InputError } from '../../utils/errors.mts'
import {
  createSupportedFilesFilter,
  filterBySupportedScanFiles,
} from '../../utils/glob.mts'

import type { ReachabilityOptions } from './perform-reachability-analysis.mts'
import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

export function selectReachabilityInputs(
  filepaths: string[],
  supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data'],
  options: Pick<
    ReachabilityOptions,
    'reachUseOnlyPregeneratedSboms' | 'reachUseNpmCdxVersions'
  >,
  report: { cwd: string; outputPath: string },
): { reachPaths: string[]; scanPaths: string[] } {
  const cdx = supportedFiles['cdx'] ?? {}
  const scanPaths = (
    options.reachUseOnlyPregeneratedSboms
      ? filterBySupportedScanFiles(filepaths, {
          cdx,
          socket: supportedFiles['socket'] ?? {},
          spdx: supportedFiles['spdx'] ?? {},
        })
      : filepaths
  ).filter(p => !isReachabilityReportPath(p, report))

  if (!options.reachUseNpmCdxVersions) {
    // Coana uses manifests such as go.mod to locate projects.
    return { reachPaths: filepaths, scanPaths }
  }
  if (
    scanPaths.length !== 1 ||
    !scanPaths.some(createSupportedFilesFilter({ cdx }))
  ) {
    throw new InputError(
      '--reach-use-npm-cdx-versions requires exactly one CycloneDX SBOM and no other SBOMs.',
    )
  }
  return { reachPaths: scanPaths, scanPaths }
}

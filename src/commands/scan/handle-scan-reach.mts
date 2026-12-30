import { applyFullExcludePaths } from './exclude-paths.mts'
import { fetchSupportedScanFileNames } from './fetch-supported-scan-file-names.mts'
import { selectReachabilityInputs } from './filter-to-pregenerated-sboms.mts'
import { finalizeTier1Scan } from './finalize-tier1-scan.mts'
import { outputScanReach } from './output-scan-reach.mts'
import { performReachabilityAnalysis } from './perform-reachability-analysis.mts'
import {
  runDynamicSbomInference,
  withoutDiscardedFacts,
} from './run-dynamic-sbom-inference.mts'
import constants from '../../constants.mts'
import { arrayUnique } from '../../utils/arrays.mts'
import { checkCommandInput } from '../../utils/check-input.mts'
import { findSocketYmlSync } from '../../utils/config.mts'
import { withTmpDir } from '../../utils/fs.mts'
import { logger } from '../../utils/logger.mts'
import { getPackageFilesForScan } from '../../utils/path-resolve.mts'
import { pluralize } from '../../utils/words.mts'
import {
  EXCLUDE_PATHS_HINTS,
  createSocketFactsWorkDir,
  socketFactsSidecar,
} from '../manifest/run-manifest-facts.mts'

import type { ReachabilityOptions } from './perform-reachability-analysis.mts'
import type { DynamicSbomInference } from './reachability-flags.mts'
import type { DynamicSbomInferenceResult } from './run-dynamic-sbom-inference.mts'
import type { OutputKind } from '../../types.mts'
import type { SocketFactsWorkDir } from '../manifest/run-manifest-facts.mts'

export type HandleScanReachConfig = {
  cwd: string
  interactive: boolean
  orgSlug: string
  outputKind: OutputKind
  outputPath: string
  reachabilityOptions: ReachabilityOptions
  targets: string[]
}

async function runScanReach(
  {
    cwd,
    interactive: _interactive,
    orgSlug,
    outputKind,
    outputPath,
    reachabilityOptions,
    targets,
  }: HandleScanReachConfig,
  // What --dynamic-sbom-inference generates facts for, with the work dir
  // Coana's run reads.
  dsi:
    | { inference: DynamicSbomInference; workDir: SocketFactsWorkDir }
    | undefined,
) {
  const { spinner } = constants

  // Extra discovery targets beyond the user's own; the reachability target
  // itself stays `targets[0]`.
  let scanTargets = targets
  let dynamicResult: DynamicSbomInferenceResult | undefined

  if (dsi) {
    logger.info('Generating Socket facts for each build root ...')
    dynamicResult = await runDynamicSbomInference({
      context: {
        coanaVersion: reachabilityOptions.reachVersion,
        disableDependencyDownloads:
          reachabilityOptions.reachDisableDependencyDownloads,
        orgSlug,
        workDir: dsi.workDir,
      },
      cwd,
      directories: targets,
      excludePaths: reachabilityOptions.excludePaths,
      fallsBackToRegularScan: false,
      hints: EXCLUDE_PATHS_HINTS,
      ...dsi.inference,
    })
    scanTargets = arrayUnique([
      ...scanTargets,
      ...(dynamicResult?.factsPaths ?? []),
    ])
  }

  // Get supported file names.
  const supportedFilesCResult = await fetchSupportedScanFileNames({
    orgSlug,
    spinner,
  })
  if (!supportedFilesCResult.ok) {
    await outputScanReach(supportedFilesCResult, {
      cwd,
      outputKind,
      outputPath,
    })
    return
  }

  spinner.start(
    'Searching for local manifest files to include in reachability analysis...',
  )

  const supportedFiles = supportedFilesCResult.data

  // Load socket.yml to respect projectIgnorePaths when collecting files.
  const socketYmlResult = findSocketYmlSync(cwd)
  const socketConfig = socketYmlResult.ok
    ? socketYmlResult.data?.parsed
    : undefined

  const { additionalScaIgnores, mergedReachabilityOptions } =
    applyFullExcludePaths({
      cwd,
      reachabilityOptions,
      target: targets[0]!,
    })

  const discovered = await withoutDiscardedFacts(
    await getPackageFilesForScan(scanTargets, supportedFiles, {
      additionalIgnores: additionalScaIgnores,
      config: socketConfig,
      cwd,
    }),
    dynamicResult?.discardedFactsPaths,
  )

  spinner.successAndStop(
    `Found ${discovered.length} ${pluralize('manifest file', discovered.length)}.`,
  )

  const { reachPaths: packagePaths } = selectReachabilityInputs(
    discovered,
    supportedFiles,
    reachabilityOptions,
    { cwd, outputPath },
  )

  const wasValidInput = checkCommandInput(outputKind, {
    nook: true,
    test: packagePaths.length > 0,
    fail: 'found no eligible files to analyze',
    message:
      'TARGET (file/dir) must contain matching / supported file types for reachability analysis',
  })
  if (!wasValidInput) {
    return
  }

  logger.success(
    `Found ${packagePaths.length} local ${pluralize('file', packagePaths.length)}`,
  )

  spinner.start('Running reachability analysis...')

  const { usageError: _usageError, ...result } =
    await performReachabilityAnalysis({
      cwd,
      factsOnlyTypes: dynamicResult?.factsOnlyTypes,
      orgSlug,
      outputKind,
      outputPath,
      packagePaths,
      reachabilityOptions: mergedReachabilityOptions,
      socketFactsSidecar: dsi && socketFactsSidecar(dsi.workDir),
      spinner,
      target: targets[0]!,
      targets,
    })

  spinner.stop()

  // Standalone reachability has no full scan to bind to, but the full
  // application reachability scan row still needs to transition to its DONE
  // terminal state — otherwise it sits at the post-Coana intermediate state forever
  // and looks indistinguishable from a stuck run. Pass `null` as the full
  // scan id; the endpoint accepts it for this flow. Best-effort: never
  // block the user-visible output on this.
  const tier1Id = result.ok ? result.data?.tier1ReachabilityScanId : undefined
  if (tier1Id) {
    const finalizeResult = await finalizeTier1Scan(tier1Id, null)
    if (!finalizeResult.ok) {
      logger.warn(
        `Failed to finalize full application reachability scan: ${finalizeResult.message}${finalizeResult.cause ? ` — ${finalizeResult.cause}` : ''}`,
      )
    }
  }

  await outputScanReach(result, { cwd, outputKind, outputPath })
}

export async function handleScanReach(
  config: HandleScanReachConfig,
): Promise<void> {
  const inference = config.reachabilityOptions.dynamicSbomInference
  // Coana's run reads what facts generation keeps in the work dir.
  return inference
    ? await withTmpDir(
        'socket-dynamic-sbom-inference-',
        async dir =>
          await runScanReach(config, {
            inference,
            workDir: await createSocketFactsWorkDir(dir, 'reachability'),
          }),
      )
    : await runScanReach(config, undefined)
}

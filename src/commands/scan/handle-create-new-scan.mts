import { promises as fs } from 'node:fs'
import path from 'node:path'

import micromatch from 'micromatch'

import { applyFullExcludePaths } from './exclude-paths.mts'
import { fetchCreateOrgFullScan } from './fetch-create-org-full-scan.mts'
import { fetchSupportedScanFileNames } from './fetch-supported-scan-file-names.mts'
import { finalizeTier1Scan } from './finalize-tier1-scan.mts'
import {
  type PrDiffReportCallback,
  handlePrDiffScan,
} from './handle-diff-scan.mts'
import { handleScanReport } from './handle-scan-report.mts'
import { isSlackNotificationConfigured } from './notifications/slack-webhook.mts'
import { outputCreateNewScan } from './output-create-new-scan.mts'
import { performReachabilityAnalysis } from './perform-reachability-analysis.mts'
import { createPythonDiffJsonFailure } from './python-diff-json.mts'
import { reportUrl } from './report-url.mts'
import {
  runDynamicSbomInference,
  warnOfLeftOutManifests,
  withoutDiscardedFacts,
} from './run-dynamic-sbom-inference.mts'
import {
  assertSubmittedFilesInsideRoot,
  stageSubmittedFiles,
  writeManifestArchive,
  writeSubmittedFilesList,
} from './submitted-files-artifacts.mts'
import constants, {
  SCAN_TYPE_SOCKET,
  SCAN_TYPE_SOCKET_TIER1,
} from '../../constants.mts'
import { arrayUnique } from '../../utils/arrays.mts'
import { checkCommandInput } from '../../utils/check-input.mts'
import { setCiExitCode } from '../../utils/ci-exit-code.mts'
import {
  compressSocketFactsForUpload,
  isReachabilityReportPath,
  snapshotSocketFacts,
} from '../../utils/coana.mts'
import { findSocketYmlSync } from '../../utils/config.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { InputError, errorMessage } from '../../utils/errors.mts'
import { withTmpDir } from '../../utils/fs.mts'
import { directoryGlob } from '../../utils/glob.mts'
import { logger } from '../../utils/logger.mts'
import { getPackageFilesForScan } from '../../utils/path-resolve.mts'
import {
  mergeSocketJsonChain,
  readOrDefaultSocketJson,
  readSocketJsonChain,
} from '../../utils/socket-json.mts'
import { socketDocsLink } from '../../utils/terminal-link.mts'
import { pluralize } from '../../utils/words.mts'
import { writeAtomicallyWithoutOverwrite } from '../../utils/write-new-file.mts'
import {
  type CiReportFiles,
  saveCiReport,
  writeCiReports,
  writeCiScanFailure,
  writeFullReachSarif,
} from '../ci/report-files.mts'
import { detectManifestActions } from '../manifest/detect-manifest-actions.mts'
import { generateAutoManifest } from '../manifest/generate_auto_manifest.mts'
import {
  createSocketFactsWorkDir,
  runBazelFacts,
  socketFactsSidecar,
} from '../manifest/run-manifest-facts.mts'
import { buildToolsFor } from '../manifest/scripts/build-tool.mts'

import type { ManifestDiscoveryOptions } from './manifest-discovery-flags.mts'
import type { ReachabilityFallback } from './output-create-new-scan.mts'
import type { FullScanReportOutcome } from './output-scan-report.mts'
import type { ReachabilityOptions } from './perform-reachability-analysis.mts'
import type { PythonDiffJsonContext } from './python-diff-json.mts'
import type { REPORT_LEVEL } from './types.mts'
import type { CResult, OutputKind } from '../../types.mts'
import type { FactsOnlyTypes } from '../../utils/coana.mts'
import type { Remap } from '../../utils/objects.mts'
import type { PrIgnoreCommand } from '../ci/pr-ignore-commands.mts'
import type {
  CommandHints,
  SocketFactsContext,
} from '../manifest/run-manifest-facts.mts'
import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

// Supported-files response keys whose files count as pre-generated SBOMs:
// CycloneDX, SPDX, and Socket facts (`.socket.facts.json`, under `socket`).
// Kept in sync with Coana's `--use-only-pregenerated-sboms` selection
// (extractPregeneratedSbomPatterns), which matches the same three keys.
const PREGENERATED_SBOM_KEYS = ['cdx', 'socket', 'spdx']

function getPregeneratedSbomPatterns(
  supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data'],
): string[] {
  const patterns: string[] = []
  for (const key of PREGENERATED_SBOM_KEYS) {
    const supported = supportedFiles[key]
    if (supported) {
      for (const entry of Object.values(
        supported as Record<string, { pattern: string }>,
      )) {
        patterns.push(`**/${entry.pattern}`)
      }
    }
  }
  return patterns
}

function filterToPregeneratedSboms(
  filepaths: string[],
  supportedFiles: SocketSdkSuccessResult<'getSupportedFiles'>['data'],
): string[] {
  const patterns = getPregeneratedSbomPatterns(supportedFiles)
  // `dot: true` lets `*`-prefixed patterns match leading-dot filenames such as
  // `.socket.facts.json` (advertised as `*.socket.facts.json`).
  return filepaths.filter(filepath =>
    micromatch.some(filepath, patterns, { dot: true, nocase: true }),
  )
}

export type GeneratedScanFiles = {
  cleanup: () => Promise<void>
  files: string[]
}

// In place of manifest discovery: the scan holds these targets' dependencies
// alone.
export type BazelScan = {
  root: string
  targets: string[]
}

export type HandleCreateNewScanConfig = {
  manifestDiscovery?: ManifestDiscoveryOptions | undefined
  autoManifest: boolean
  baselineScanId?: string | undefined
  resolvePrBaseline?:
    | ((scanType: string) => Promise<CResult<string | undefined>>)
    | undefined
  bazel?: BazelScan | undefined
  onDiffReport?: PrDiffReportCallback | undefined
  pythonJsonFormat?: boolean | undefined
  pythonJsonContext?: PythonDiffJsonContext | undefined
  strictBlocking?: boolean | undefined
  branchName: string
  commitHash: string
  commitMessage: string
  committers: string
  cwd: string
  defaultBranch: boolean
  // Supplies the complete scan input and replaces manifest discovery.
  generateScanFiles?: (() => Promise<GeneratedScanFiles>) | undefined
  // The flags the invoking command takes that facts generation's remedies may
  // name; none by default.
  hints?: CommandHints | undefined
  interactive: boolean
  integrationType?: 'azure' | 'github' | 'gitlab' | undefined
  integrationOrgSlug?: string | undefined
  orgSlug: string
  pendingHead: boolean
  pullRequest: number
  pullRequestUrl?: string | undefined
  prIgnoreCommands?: PrIgnoreCommand[] | undefined
  outputKind: OutputKind
  reach: Remap<
    ReachabilityOptions & {
      reachFallbackToRegularScan: boolean
      runReachabilityAnalysis: boolean
    }
  >
  readOnly: boolean
  repoName: string
  fullScanArtifacts?: boolean | undefined
  reportFiles?: CiReportFiles | undefined
  report: boolean
  reportOnlyFullScan?: boolean | undefined
  onFullScanReport?: ((outcome: FullScanReportOutcome) => void) | undefined
  reportLevel: REPORT_LEVEL
  saveSubmittedFilesList?: string | undefined
  saveManifestTar?: string | undefined
  targets: string[]
  workspaceScan?: boolean | undefined
  workspaceRelativeExcludes?: boolean | undefined
  tmp: boolean
  workspace?: string | undefined
}

async function createNewScan(
  {
    autoManifest,
    baselineScanId,
    bazel,
    branchName,
    commitHash,
    commitMessage,
    committers,
    cwd,
    defaultBranch,
    fullScanArtifacts,
    hints = { flags: new Set() },
    integrationOrgSlug,
    integrationType,
    interactive,
    manifestDiscovery,
    onDiffReport,
    onFullScanReport,
    orgSlug,
    outputKind,
    pendingHead,
    prIgnoreCommands = [],
    pullRequest,
    pullRequestUrl,
    pythonJsonContext,
    pythonJsonFormat = false,
    reach,
    readOnly,
    repoName,
    report,
    reportFiles,
    reportLevel,
    reportOnlyFullScan = false,
    resolvePrBaseline,
    saveManifestTar: manifestTarPath,
    saveSubmittedFilesList: submittedFilesListPath,
    strictBlocking = false,
    targets,
    tmp,
    workspace,
    workspaceRelativeExcludes = false,
    workspaceScan = false,
  }: HandleCreateNewScanConfig,
  scanFiles: string[] | undefined,
): Promise<void> {
  const generatedFiles = new Set(scanFiles)
  let scanTargets = targets

  debugFn(
    'notice',
    `Creating new scan for ${orgSlug}/${workspace ? `${workspace}/` : ''}${repoName}`,
  )
  debugDir('inspect', {
    autoManifest,
    branchName,
    commitHash,
    defaultBranch,
    interactive,
    pendingHead,
    pullRequest,
    readOnly,
    report,
    reportLevel,
    targets,
    tmp,
    workspace,
  })

  let factsOnlyTypes: FactsOnlyTypes | undefined
  let discardedFactsPaths: string[] | undefined
  let leftOutFailed = false
  let reachabilityFallback: ReachabilityFallback | undefined
  const fromScanRoot = (patterns: string[]) =>
    workspaceRelativeExcludes && patterns.length
      ? targets.flatMap(target =>
          patterns.map(pattern => directoryGlob(target, pattern)),
        )
      : patterns

  // Coana's reachability run reads what facts generation keeps in the work
  // dir, so it lives until the analysis below is done.
  await withTmpDir('socket-auto-manifest-', async manifestTmpDir => {
    const factsContext: SocketFactsContext = {
      coanaVersion: reach.reachVersion,
      disableDependencyDownloads: reach.reachDisableDependencyDownloads,
      orgSlug,
      workDir: reach.runReachabilityAnalysis
        ? await createSocketFactsWorkDir(
            path.join(manifestTmpDir, 'socket-facts-work'),
            'reachability',
          )
        : undefined,
    }
    let bazelFacts: string[] | undefined
    if (bazel) {
      logger.info('Generating Socket facts for the Bazel targets ...')
      const result = await runBazelFacts({
        context: factsContext,
        root: bazel.root,
        targets: bazel.targets,
      })
      // As auto-manifest does, so a --json caller gets the failure too.
      if (!result) {
        throw new Error(
          `Socket facts generation failed for the Bazel targets ${bazel.targets.join(' ')}`,
        )
      }
      // The scan is of the targets alone.
      generatedFiles.add(result.targetPath)
      bazelFacts = [result.targetPath]
    } else if (autoManifest || reach.dynamicSbomInference) {
      logger.info('Auto-generating manifest files ...')
      debugFn('notice', 'Manifest auto-generation enabled')

      if (reach.dynamicSbomInference) {
        // Recursively discover and generate Socket facts for every
        // independent dotnet/gradle/sbt/maven build root instead of only the
        // one at cwd. This runs on its own, so nothing outside those
        // ecosystems is generated unless --auto-manifest also asked for it.
        const dynamicResult = await runDynamicSbomInference({
          context: factsContext,
          cwd,
          directories: targets,
          workspaceScan,
          excludePaths: fromScanRoot(reach.excludePaths),
          fallsBackToRegularScan: reach.reachFallbackToRegularScan,
          hints,
          excludedEcosystems: manifestDiscovery?.excludedEcosystems,
          ...reach.dynamicSbomInference,
        })
        for (const file of dynamicResult?.factsPaths ?? []) {
          generatedFiles.add(file)
        }
        scanTargets = arrayUnique([
          ...scanTargets,
          ...(dynamicResult?.factsPaths ?? []),
        ])
        factsOnlyTypes = dynamicResult?.factsOnlyTypes
        discardedFactsPaths = dynamicResult?.discardedFactsPaths
        leftOutFailed = !!dynamicResult?.leftOutFailed
        reachabilityFallback = dynamicResult?.withoutFacts
        if (reachabilityFallback) {
          logger.warn(
            `${reachabilityFallback.message}. Falling back to a regular SCA scan without reachability results.\n${reachabilityFallback.cause}`,
          )
        }
      }

      const generationRoots = workspaceScan
        ? targets.map(target => path.resolve(cwd, target))
        : [cwd]
      for (let i = 0; autoManifest && i < generationRoots.length; i += 1) {
        const generationRoot = generationRoots[i]!
        const sockJson = workspaceScan
          ? mergeSocketJsonChain(readSocketJsonChain(generationRoot, cwd))
          : readOrDefaultSocketJson(generationRoot)
        // Run build tools one directory at a time to bound memory.
        // eslint-disable-next-line no-await-in-loop
        const detected = await detectManifestActions(
          sockJson,
          generationRoot,
          manifestDiscovery?.excludedEcosystems,
        )
        debugDir('inspect', { detected })

        if (reach.dynamicSbomInference) {
          // Already generated recursively above; resolving cwd's own build
          // root a second time would race on the same facts file.
          for (const tool of buildToolsFor(
            reach.dynamicSbomInference.purlTypes,
          )) {
            detected[tool] = false
          }
        }

        // eslint-disable-next-line no-await-in-loop
        const autoManifestResult = await generateAutoManifest({
          context: factsContext,
          cwd: generationRoot,
          excludeBase: workspaceRelativeExcludes ? generationRoot : cwd,
          detected,
          excludePaths: reach.excludePaths,
          hints,
          outputKind,
          sockJson,
          verbose: false,
        })
        if (autoManifestResult.generatedFiles.length) {
          for (const file of autoManifestResult.generatedFiles) {
            generatedFiles.add(file)
          }
          scanTargets = Array.from(
            new Set([...scanTargets, ...autoManifestResult.generatedFiles]),
          )
        }
      }
      logger.info('Auto-generation finished. Proceeding with Scan creation.')
    }

    const { spinner } = constants

    const supportedFilesCResult = await fetchSupportedScanFileNames({
      orgSlug,
      spinner,
    })
    if (!supportedFilesCResult.ok) {
      debugFn('warn', 'Failed to fetch supported scan file names')
      debugDir('inspect', { supportedFilesCResult })
      await outputCreateNewScan(supportedFilesCResult, {
        failureKind: 'api',
        interactive,
        outputKind,
        reportFiles,
        fullScanArtifacts,
        pythonJsonFormat,
        pythonJsonContext,
      })
      return
    }
    debugFn(
      'notice',
      `Fetched ${supportedFilesCResult.data['size']} supported file types`,
    )

    spinner.start('Searching for local files to include in scan...')

    const supportedFiles = supportedFilesCResult.data

    // Load socket.yml to respect projectIgnorePaths when collecting files.
    const socketYmlResult = findSocketYmlSync(cwd)
    const socketConfig = socketYmlResult.ok
      ? socketYmlResult.data?.parsed
      : undefined

    const { additionalScaIgnores, mergedReachabilityOptions } =
      applyFullExcludePaths({
        cwd,
        reachabilityOptions: reach,
        // CI globs start at each workspace root, as does the reach check.
        target: workspaceRelativeExcludes ? '.' : targets[0]!,
      })

    const packagePaths =
      scanFiles ??
      bazelFacts ??
      (await withoutDiscardedFacts(
        await getPackageFilesForScan(scanTargets, supportedFiles, {
          ...manifestDiscovery,
          // Escape literal workspace names after glob normalization so names
          // like [web] keep their escapes.
          additionalIgnores: fromScanRoot(additionalScaIgnores),
          config: socketConfig,
          cwd,
          ...(workspaceScan && { literalPaths: true }),
        }),
        discardedFactsPaths,
      ))

    spinner.successAndStop(
      `Found ${packagePaths.length} ${pluralize('file', packagePaths.length)} to include in scan.`,
    )

    const inputFailure = {
      nook: true,
      test: packagePaths.length > 0,
      fail: `found no eligible files to scan. See supported manifest files at ${socketDocsLink('/docs/manifest-file-detection-in-socket', 'docs.socket.dev')}`,
      message:
        'TARGET (file/dir) must contain matching / supported file types for a scan',
    }
    const wasValidInput = pythonJsonFormat
      ? inputFailure.test
      : checkCommandInput(outputKind, inputFailure)
    if (!wasValidInput) {
      debugFn('warn', 'No eligible files found to scan')
      if (pythonJsonFormat) {
        await outputCreateNewScan(
          { ok: false, message: 'Input error', cause: inputFailure.fail },
          {
            outputKind,
            pythonJsonFormat,
            pythonJsonContext,
            reportFiles,
            fullScanArtifacts,
          },
        )
      } else if (reportFiles) {
        await writeCiScanFailure(
          reportFiles,
          { ok: false, message: 'Input error', cause: inputFailure.fail },
          fullScanArtifacts,
          pythonJsonContext,
        )
      }
      setCiExitCode('usage', 2)
      return
    }

    logger.success(
      `Found ${packagePaths.length} local ${pluralize('file', packagePaths.length)}`,
    )

    debugDir('inspect', { packagePaths })

    if (readOnly) {
      logger.log('[ReadOnly] Bailing now')
      debugFn('notice', 'Read-only mode, exiting early')
      return
    }

    let scanPaths: string[] = packagePaths
    let tier1ReachabilityScanId: string | undefined
    let reachabilityReport: string | undefined

    // If reachability is enabled, perform reachability analysis.
    if (reach.runReachabilityAnalysis && !reachabilityFallback) {
      logger.error('')
      logger.info('Starting reachability analysis...')
      debugFn('notice', 'Reachability analysis enabled')
      debugDir('inspect', { reachabilityOptions: mergedReachabilityOptions })

      const outputPath =
        reportFiles?.reachOutputFile && !reach.reachRetainFactsFile
          ? path.join(manifestTmpDir, constants.DOT_SOCKET_DOT_FACTS_JSON)
          : constants.DOT_SOCKET_DOT_FACTS_JSON
      const factsSnapshot = await snapshotSocketFacts(packagePaths, {
        cwd,
        outputPath,
        tmpDir: manifestTmpDir,
      })

      spinner.start()

      const combined = workspaceRelativeExcludes && targets.length > 1
      const { usageError, ...reachResult } = await performReachabilityAnalysis({
        outputPath,
        cwd,
        factsOnlyTypes,
        orgSlug,
        outputKind,
        packagePaths,
        reachabilityOptions: combined
          ? {
              ...mergedReachabilityOptions,
              reachExcludePaths: fromScanRoot(
                mergedReachabilityOptions.reachExcludePaths,
              ),
            }
          : mergedReachabilityOptions,
        includeDirs: combined
          ? targets.map(dir => directoryGlob(dir, '**'))
          : undefined,
        repoName,
        socketFactsSidecar:
          factsContext.workDir && socketFactsSidecar(factsContext.workDir),
        spinner,
        target: combined ? '.' : targets[0]!,
        targets,
      })

      spinner.stop()

      if (!reachResult.ok) {
        if (reach.reachFallbackToRegularScan && !usageError) {
          reachabilityFallback = {
            cause: reachResult.cause,
            message: reachResult.message,
          }
          // Restore the pre-analysis facts files: the regular scan must upload
          // the inputs it would have had without --reach, not partial output.
          await factsSnapshot.restore()
          logger.warn(
            `Reachability analysis failed: ${reachResult.message}${reachResult.cause ? ` — ${reachResult.cause}` : ''}. Falling back to a regular SCA scan without reachability results.`,
          )
        } else {
          await outputCreateNewScan(reachResult, {
            failureKind: usageError ? 'usage' : undefined,
            interactive,
            outputKind,
            reportFiles,
            fullScanArtifacts,
            pythonJsonFormat,
            pythonJsonContext,
          })
          return
        }
      } else {
        logger.success('Reachability analysis completed successfully')

        reachabilityReport = reachResult.data?.reachabilityReport
        if (reachabilityReport) {
          generatedFiles.add(reachabilityReport)
        }

        // Upload Coana's inputs next to its report: depscan drops the report's
        // components without public metadata, such as private libraries.
        const pathsForScan = (
          reach.reachUseOnlyPregeneratedSboms
            ? filterToPregeneratedSboms(packagePaths, supportedFiles)
            : packagePaths
        ).filter(
          p =>
            !isReachabilityReportPath(p, {
              cwd,
              outputPath: constants.DOT_SOCKET_DOT_FACTS_JSON,
            }),
        )

        scanPaths = [
          ...pathsForScan,
          ...(reachabilityReport ? [reachabilityReport] : []),
        ]

        tier1ReachabilityScanId = reachResult.data?.tier1ReachabilityScanId
      }
    }
    if (leftOutFailed) {
      warnOfLeftOutManifests(
        reach.runReachabilityAnalysis &&
          !reachabilityFallback &&
          reach.reachUseOnlyPregeneratedSboms,
      )
    }

    const reachabilityEnabled =
      reach.runReachabilityAnalysis && !reachabilityFallback
    const scanType = reachabilityEnabled
      ? SCAN_TYPE_SOCKET_TIER1
      : SCAN_TYPE_SOCKET
    if (resolvePrBaseline) {
      const baseline = await resolvePrBaseline(scanType)
      if (!baseline.ok) {
        return
      }
      baselineScanId = baseline.data
    }

    // Brotli-compress any .socket.facts.json paths in scanPaths just before
    // upload. depscan's api-v0 multipart boundary streams brotli decode based
    // on the .br filename suffix. Coana keeps writing plain .socket.facts.json
    // on disk, so the local read paths (extractTier1ReachabilityScanId,
    // extractReachabilityErrors) stay correct. The cleanup() in the finally
    // block removes the temp dirs whether the upload succeeded or threw.
    let snapshot: Awaited<ReturnType<typeof stageSubmittedFiles>> | undefined
    const privateReport =
      reportFiles?.reachOutputFile && !reach.reachRetainFactsFile
        ? reachabilityReport
        : undefined
    try {
      await assertSubmittedFilesInsideRoot(scanPaths, cwd, targets)
    } catch (error) {
      await outputCreateNewScan(
        {
          ok: false,
          code: 2,
          message: 'Refusing to upload scan files',
          cause: errorMessage(error),
        },
        {
          failureKind: 'usage',
          outputKind,
          pythonJsonFormat,
          pythonJsonContext,
          reportFiles,
          fullScanArtifacts,
        },
      )
      return
    }
    if (manifestTarPath || privateReport) {
      try {
        snapshot = await stageSubmittedFiles(
          scanPaths,
          cwd,
          generatedFiles,
          path.join(manifestTmpDir, 'submitted-files'),
          privateReport,
        )
      } catch (error) {
        setCiExitCode('infrastructure')
        if (privateReport) {
          logger.fail(
            `Could not stage reach facts for upload: ${errorMessage(error)}`,
          )
          return
        }
        logger.fail(
          `Could not stage submitted manifest archive for ${manifestTarPath}: ${errorMessage(error)}`,
        )
      }
    }
    const uploadCwd = snapshot?.cwd ?? cwd
    const compressed = await compressSocketFactsForUpload(
      snapshot?.paths ?? scanPaths,
      uploadCwd,
    )
    let submittedPaths = scanPaths
    let fullScanCResult: Awaited<ReturnType<typeof fetchCreateOrgFullScan>>
    try {
      fullScanCResult = await fetchCreateOrgFullScan(
        compressed.paths,
        orgSlug,
        {
          commitHash,
          commitMessage,
          committers,
          pullRequest,
          integrationType,
          integrationOrgSlug,
          repoName,
          branchName,
          scanType,
          workspace,
        },
        {
          cwd: uploadCwd,
          defaultBranch,
          pendingHead,
          tmp,
          ...(submittedFilesListPath || snapshot
            ? {
                sdkOpts: {
                  onFileValidation(validPaths, invalidPaths) {
                    const accepted = new Set(validPaths)
                    submittedPaths = scanPaths.filter((_file, index) =>
                      accepted.has(
                        path
                          .resolve(uploadCwd, compressed.paths[index]!)
                          .replaceAll('\\', '/'),
                      ),
                    )
                    logger.warn(
                      `Skipping ${invalidPaths.length} unreadable scan files.`,
                    )
                    return { shouldContinue: true }
                  },
                },
              }
            : {}),
        },
      )
    } finally {
      await compressed.cleanup()
    }

    const scanId = fullScanCResult.ok ? fullScanCResult.data?.id : undefined

    if (scanId && reportFiles?.support) {
      reportFiles.support.scanId = scanId
    }
    if (scanId && submittedFilesListPath) {
      try {
        await writeSubmittedFilesList(
          submittedPaths,
          cwd,
          submittedFilesListPath,
          generatedFiles,
        )
      } catch (error) {
        setCiExitCode('infrastructure')
        logger.fail(
          `Could not write submitted file list to ${submittedFilesListPath}: ${errorMessage(error)}`,
        )
      }
    }
    if (scanId && manifestTarPath && snapshot) {
      try {
        await writeManifestArchive(
          snapshot,
          new Set(submittedPaths.map(file => path.resolve(cwd, file))),
          manifestTarPath,
        )
      } catch (error) {
        setCiExitCode('infrastructure')
        logger.fail(
          `Could not write submitted manifest archive to ${manifestTarPath}: ${errorMessage(error)}`,
        )
      }
    }

    let reachabilityLinked = false
    if (reach && scanId && tier1ReachabilityScanId) {
      const finalizeResult = await finalizeTier1Scan(
        tier1ReachabilityScanId,
        scanId,
      )
      reachabilityLinked = finalizeResult.ok
      if (!finalizeResult.ok) {
        logger.warn(
          `Scan ${scanId} was created but its reachability report could not be linked. The local report was kept: ${finalizeResult.message}${finalizeResult.cause ? ` — ${finalizeResult.cause}` : ''}`,
        )
      }
    } else if (
      reach.runReachabilityAnalysis &&
      scanId &&
      !tier1ReachabilityScanId &&
      !reachabilityFallback
    ) {
      // Reachability analysis ran and a scan was created, but no full
      // application reachability scan id was extracted from the facts file.
      // Surface this instead of silently skipping finalize — otherwise the
      // reachability row stays stuck (e.g. at COANA_DONE) and the full scan is
      // never linked to its reachability report.
      logger.warn(
        'Reachability analysis ran but no full application reachability scan ID was found; skipping reachability finalize. The scan was created but its reachability report was not linked.',
      )
    }

    // A scan without --reach would upload a leftover report as an SBOM with
    // stale reachability results; a failed scan keeps it for debugging.
    let notificationReachabilityFacts: unknown
    if (
      report &&
      fullScanCResult.ok &&
      reachabilityEnabled &&
      reachabilityReport &&
      (reportFiles?.fullSarif ||
        reportFiles?.reachableOnly ||
        isSlackNotificationConfigured())
    ) {
      try {
        notificationReachabilityFacts = JSON.parse(
          await fs.readFile(path.resolve(cwd, reachabilityReport), 'utf8'),
        ) as unknown
      } catch {
        logger.warn('Reachability facts could not be read for this scan.')
      }
    }

    const factsFile = reportFiles?.reachOutputFile
    if (fullScanCResult.ok && factsFile) {
      await saveCiReport(async () => {
        if (!reachabilityReport) {
          throw new InputError(
            'No reach facts to save. Check the reach step and try again.',
          )
        }
        const source = path.resolve(cwd, reachabilityReport)
        await writeAtomicallyWithoutOverwrite(factsFile, async temporary => {
          await fs.copyFile(source, temporary)
          await fs.chmod(temporary, 0o600)
        })
      })
    }

    if (fullScanCResult.ok && reportFiles?.fullSarif) {
      await writeFullReachSarif(
        reportFiles.fullSarif,
        notificationReachabilityFacts,
      )
    }

    if (
      fullScanCResult.ok &&
      scanId &&
      reachabilityLinked &&
      reachabilityReport &&
      !reach.reachRetainFactsFile
    ) {
      try {
        await fs.unlink(path.resolve(cwd, reachabilityReport))
        debugFn(
          'notice',
          `[socket-facts] removed coana output after successful scan: ${reachabilityReport}`,
        )
      } catch {
        // Best-effort — file may already be gone or unwritable.
      }
    }

    if (report && fullScanCResult.ok) {
      if (scanId) {
        if (baselineScanId) {
          await handlePrDiffScan({
            externalHref: pullRequestUrl,
            ignoreCommands: prIgnoreCommands,
            id1: baselineScanId,
            id2: scanId,
            headScanUrl: reportUrl(fullScanCResult.data.html_report_url),
            onDiffReport,
            orgSlug,
            outputKind,
            reportFiles,
            pythonJsonFormat,
            pythonJsonContext,
            notificationContext: {
              repository: repoName,
              branch: branchName,
              pullRequest,
              commitSha: commitHash || undefined,
              reachabilityEnabled,
              reachabilityFacts: notificationReachabilityFacts,
            },
            strictBlocking,
          })
        } else {
          if (reportOnlyFullScan && strictBlocking) {
            logger.warn(
              '--strict-blocking applies only when comparing two scans.',
            )
          }
          if (reportFiles?.needsDiff && !fullScanArtifacts) {
            await writeCiReports(
              reportFiles,
              createPythonDiffJsonFailure(
                'Scan comparison could not be completed',
                'No reliable PR baseline was available.',
                pythonJsonContext,
              ),
            )
          }
          const outcome = await handleScanReport({
            ...(reportFiles?.gitlabSecurityFile && {
              enableGitlabSecurity: true,
              gitlabSecurityFile: reportFiles.gitlabSecurityFile,
            }),
            filepath: '-',
            companionPaths: fullScanArtifacts
              ? reportFiles?.companionPaths
              : undefined,
            fold: constants.FOLD_SETTING_VERSION,
            includeLicensePolicy: true,
            orgSlug,
            outputKind,
            incompleteDiffContext: pythonJsonFormat
              ? (pythonJsonContext ?? {})
              : undefined,
            reportLevel,
            reportOnly: reportOnlyFullScan,
            scanUrl: reportUrl(fullScanCResult.data.html_report_url),
            scanId,
            short: false,
            notificationContext: {
              repository: repoName,
              branch: branchName,
              pullRequest,
              commitSha: commitHash || undefined,
              reachabilityEnabled,
              reachabilityFacts: notificationReachabilityFacts,
            },
          })
          if (outcome) {
            onFullScanReport?.(outcome)
          }
        }
      } else {
        await outputCreateNewScan(
          {
            ok: false,
            message: 'Missing Scan ID',
            cause: 'Server did not respond with a scan ID',
            data: fullScanCResult.data,
          },
          {
            failureKind: 'api',
            interactive,
            outputKind,
            reportFiles,
            fullScanArtifacts,
            pythonJsonFormat,
            pythonJsonContext,
            reachabilityFallback,
          },
        )
      }
    } else {
      spinner.stop()

      await outputCreateNewScan(fullScanCResult, {
        failureKind: 'api',
        interactive,
        outputKind,
        reportFiles,
        fullScanArtifacts,
        pythonJsonFormat,
        pythonJsonContext,
        reachabilityFallback,
      })
    }
  })
}

export async function handleCreateNewScan(
  config: HandleCreateNewScanConfig,
): Promise<void> {
  const generated = await config.generateScanFiles?.()
  try {
    await createNewScan(config, generated?.files)
  } finally {
    await generated?.cleanup()
  }
}

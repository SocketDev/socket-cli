import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { isOmittedReachValue } from './reachability-units.mts'
import { assertSubmittedFilesInsideRoot } from './submitted-files-artifacts.mts'
import constants, { COANA_CLI_VERSION } from '../../constants.mts'
import { handleApiCall } from '../../utils/api.mts'
import { spawnCoana } from '../../utils/coana/release.mts'
import {
  DISABLE_DEPENDENCY_DOWNLOADS_FLAG,
  extractTier1ReachabilityScanId,
  isReachabilityReportPath,
  useOnlySocketFactsArtifactsFlags,
} from '../../utils/coana.mts'
import { errorMessage } from '../../utils/errors.mts'
import { logger } from '../../utils/logger.mts'
import { hasEnterpriseOrgPlan } from '../../utils/organization.mts'
import { setupSdk } from '../../utils/sdk.mts'
import { socketDevLink } from '../../utils/terminal-link.mts'
import { fetchOrganization } from '../organization/fetch-organization-list.mts'

import type {
  DynamicSbomInference,
  ReachSeverity,
} from './reachability-flags.mts'
import type { CResult, OutputKind } from '../../types.mts'
import type { FactsOnlyTypes } from '../../utils/coana.mts'
import type { PURL_Type } from '../../utils/ecosystem.mts'
import type { Spinner } from '../../utils/spinner.mts'
import type { SocketFactsSidecarEntry } from '../manifest/run-manifest-facts.mts'
import type { StdioOptions } from 'node:child_process'

export type ReachabilityOptions = {
  // Undefined when off.
  dynamicSbomInference: DynamicSbomInference | undefined
  excludePaths: string[]
  // GHSA IDs. Empty means all advisories.
  reachAdvisories: string[]
  reachAnalysisMemoryLimit: string
  reachAnalysisTimeout: string
  reachConcurrency: number
  reachContinueOnAnalysisErrors: boolean
  reachContinueOnInstallErrors: boolean
  reachContinueOnMissingLockFiles: boolean
  reachContinueOnNoSourceFiles: boolean
  reachDebug: boolean
  reachDetailedAnalysisLogFile: boolean
  reachDisableDependencyDownloads: boolean
  reachDisableExternalToolChecks: boolean
  reachDisableAnalytics: boolean
  reachEcosystems: PURL_Type[]
  reachExcludePaths: string[]
  reachIncompleteAnalysisAsError: boolean
  reachMinSeverity?: ReachSeverity | undefined
  reachRetainFactsFile: boolean
  reachSkipCache: boolean
  reachUseNpmCdxVersions: boolean
  reachUseOnlyPregeneratedSboms: boolean
  reachVersion: string | undefined
}

export type ReachabilityAnalysisOptions = {
  cwd?: string | undefined
  // Purl types whose artifacts Coana takes only from facts files.
  factsOnlyTypes?: FactsOnlyTypes | undefined
  includeDirs?: string[] | undefined
  // Required: the manifest upload they drive produces the tar hash Coana needs
  // to run without Docker.
  orgSlug: string
  outputKind?: OutputKind | undefined
  outputPath?: string | undefined
  packagePaths: string[]
  reachabilityOptions: ReachabilityOptions
  repoName?: string | undefined
  // What facts generation kept of each build root, for Coana to read back.
  socketFactsSidecar?: SocketFactsSidecarEntry[] | undefined
  spinner?: Spinner | undefined
  target: string
  targets?: readonly string[] | undefined
}

export type ReachabilityAnalysisResult = {
  reachabilityReport: string
  tier1ReachabilityScanId: string | undefined
}

export async function performReachabilityAnalysis(
  options: ReachabilityAnalysisOptions,
): Promise<CResult<ReachabilityAnalysisResult> & { usageError?: true }> {
  const {
    cwd = process.cwd(),
    factsOnlyTypes,
    includeDirs,
    orgSlug,
    outputKind = 'text',
    outputPath,
    packagePaths,
    reachabilityOptions,
    repoName,
    socketFactsSidecar,
    spinner,
    target,
  } = { __proto__: null, ...options } as ReachabilityAnalysisOptions

  const outputFilePath = outputPath || constants.DOT_SOCKET_DOT_FACTS_JSON
  const uploadPaths = packagePaths.filter(
    p => !isReachabilityReportPath(p, { cwd, outputPath: outputFilePath }),
  )
  if (
    reachabilityOptions.reachUseOnlyPregeneratedSboms &&
    !uploadPaths.length
  ) {
    return {
      ok: false,
      code: 2,
      usageError: true,
      message: 'No pregenerated SBOMs found for reachability analysis.',
    }
  }

  // Determine the analysis target - make it relative to cwd if absolute.
  let analysisTarget = target
  if (path.isAbsolute(analysisTarget)) {
    analysisTarget = path.relative(cwd, analysisTarget) || '.'
  }

  // Check if user has enterprise plan for reachability analysis.
  const orgsCResult = await fetchOrganization()
  if (!orgsCResult.ok) {
    const httpCode = (orgsCResult.data as { code?: number } | undefined)?.code
    if (httpCode === constants.HTTP_STATUS_UNAUTHORIZED) {
      return {
        ok: false,
        message: 'Authentication failed',
        cause:
          'Your API token appears to be invalid, expired, or revoked. Please check your token and try again.',
      }
    }
    return {
      ok: false,
      message: 'Unable to verify plan permissions',
      cause:
        'Failed to fetch organization information to verify enterprise plan access',
    }
  }

  const { organizations } = orgsCResult.data

  if (!hasEnterpriseOrgPlan(organizations)) {
    return {
      ok: false,
      message:
        'Full application reachability analysis requires an enterprise plan',
      cause: `Please ${socketDevLink('upgrade your plan', '/pricing')}. This feature is only available for organizations with an enterprise plan.`,
    }
  }

  const wasSpinning = !!spinner?.isSpinning

  // Setup SDK for uploading manifests
  const sockSdkCResult = await setupSdk()
  if (!sockSdkCResult.ok) {
    return sockSdkCResult
  }

  const sockSdk = sockSdkCResult.data

  try {
    await assertSubmittedFilesInsideRoot(
      uploadPaths,
      cwd,
      options.targets ?? [target],
    )
  } catch (error) {
    spinner?.stop()
    return {
      ok: false,
      code: 2,
      message: 'Refusing to upload manifests',
      cause: errorMessage(error),
      usageError: true,
    }
  }

  spinner?.start('Uploading manifests for reachability analysis...')

  // Ensure uploaded manifest files are relative to analysis target as coana resolves SBOM manifest files relative to this path
  const uploadCResult = await handleApiCall(
    sockSdk.uploadManifestFiles(orgSlug, uploadPaths, {
      pathsRelativeTo: path.resolve(cwd, analysisTarget),
    }),
    {
      description: 'upload manifests',
      spinner,
    },
  )

  spinner?.stop()

  if (!uploadCResult.ok) {
    if (wasSpinning) {
      spinner.start()
    }
    return uploadCResult
  }

  const tarHash = (uploadCResult.data as { tarHash?: string } | undefined)
    ?.tarHash
  if (!tarHash) {
    if (wasSpinning) {
      spinner.start()
    }
    return {
      ok: false,
      message: 'Failed to get manifest tar hash',
      cause: 'Server did not return a tar hash for the uploaded manifests',
    }
  }

  spinner?.start()
  spinner?.success(`Manifests uploaded successfully. Tar hash: ${tarHash}`)

  spinner?.start()
  spinner?.infoAndStop('Running reachability analysis with Coana...')

  // Temp file for --socket-facts-sidecar, removed in the finally below.
  // Written even when empty with factsOnlyTypes: `coana run` rejects the
  // facts-only flag without one.
  let sidecarPath: string | undefined
  if (factsOnlyTypes || socketFactsSidecar?.length) {
    sidecarPath = path.join(
      tmpdir(),
      `socket-facts-sidecar-${randomUUID()}.json`,
    )
    await fs.writeFile(sidecarPath, JSON.stringify(socketFactsSidecar ?? []))
  }

  // Build Coana arguments.
  const coanaArgs = [
    'run',
    analysisTarget,
    '--output-dir',
    path.dirname(outputFilePath),
    '--socket-mode',
    outputFilePath,
    '--disable-report-submission',
    ...(isOmittedReachValue(reachabilityOptions.reachAnalysisTimeout)
      ? []
      : ['--analysis-timeout', reachabilityOptions.reachAnalysisTimeout]),
    ...(isOmittedReachValue(reachabilityOptions.reachAnalysisMemoryLimit)
      ? []
      : ['--memory-limit', reachabilityOptions.reachAnalysisMemoryLimit]),
    ...(reachabilityOptions.reachConcurrency
      ? ['--concurrency', `${reachabilityOptions.reachConcurrency}`]
      : []),
    ...(reachabilityOptions.reachContinueOnAnalysisErrors
      ? ['--reach-continue-on-analysis-errors']
      : []),
    ...(reachabilityOptions.reachContinueOnInstallErrors
      ? ['--reach-continue-on-install-errors']
      : []),
    ...(reachabilityOptions.reachContinueOnMissingLockFiles
      ? ['--reach-continue-on-missing-lock-files']
      : []),
    ...(reachabilityOptions.reachContinueOnNoSourceFiles
      ? ['--reach-continue-on-no-source-files']
      : []),
    ...(reachabilityOptions.reachDebug ? ['--debug'] : []),
    ...(reachabilityOptions.reachDetailedAnalysisLogFile
      ? ['--print-analysis-log-file']
      : []),
    ...(reachabilityOptions.reachDisableAnalytics
      ? ['--disable-analytics-sharing']
      : []),
    ...(reachabilityOptions.reachDisableDependencyDownloads
      ? [DISABLE_DEPENDENCY_DOWNLOADS_FLAG]
      : []),
    ...(reachabilityOptions.reachDisableExternalToolChecks
      ? ['--disable-external-tool-checks']
      : []),
    ...(reachabilityOptions.reachIncompleteAnalysisAsError
      ? ['--incomplete-analysis-as-error']
      : []),
    // Older Coana versions split analyses unless this is passed.
    '--disable-analysis-splitting',
    '--run-without-docker',
    '--manifests-tar-hash',
    tarHash,
    // Empty reachEcosystems implies scanning all ecosystems.
    ...(reachabilityOptions.reachEcosystems.length
      ? ['--purl-types', ...reachabilityOptions.reachEcosystems]
      : []),
    ...(reachabilityOptions.reachMinSeverity
      ? ['--min-severity', reachabilityOptions.reachMinSeverity]
      : []),
    ...(reachabilityOptions.reachAdvisories.length
      ? ['--ghsas', ...reachabilityOptions.reachAdvisories]
      : []),
    ...(includeDirs?.length ? ['--include-dirs', ...includeDirs] : []),
    ...(reachabilityOptions.reachExcludePaths.length
      ? ['--exclude-dirs', ...reachabilityOptions.reachExcludePaths]
      : []),
    ...(factsOnlyTypes ? useOnlySocketFactsArtifactsFlags(factsOnlyTypes) : []),
    ...(reachabilityOptions.reachSkipCache ? ['--skip-cache-usage'] : []),
    ...(reachabilityOptions.reachUseOnlyPregeneratedSboms
      ? ['--use-only-pregenerated-sboms']
      : []),
    ...(reachabilityOptions.reachUseNpmCdxVersions
      ? ['--use-npm-cdx-versions']
      : []),
    ...(sidecarPath ? ['--socket-facts-sidecar', sidecarPath] : []),
  ]

  // In machine-readable modes (--json/--markdown) the final payload is written
  // to stdout by the output layer. Coana streams progress/logs over stdout
  // under `inherit`, which would corrupt that payload, so redirect the child's
  // stdout to our stderr (fd 2). Progress stays visible for humans and
  // `2>/dev/null` isolates the JSON/markdown. stdin and stderr stay inherited.
  const coanaStdio: StdioOptions =
    outputKind === 'text' ? 'inherit' : ['inherit', 2, 'inherit']

  try {
    // Run Coana with the manifests tar hash.
    const coanaResult = await spawnCoana(coanaArgs, orgSlug, {
      coanaVersion: reachabilityOptions.reachVersion,
      cwd,
      repoName,
      spinner,
      stdio: coanaStdio,
    })

    if (wasSpinning) {
      spinner.start()
    }

    if (!coanaResult.ok) {
      const coanaVersion = reachabilityOptions.reachVersion || COANA_CLI_VERSION
      logger.error(
        `Coana reachability analysis failed. Version: ${coanaVersion}, target: ${analysisTarget}, cwd: ${cwd}`,
      )
      if (coanaResult.message) {
        logger.error(`Details: ${coanaResult.message}`)
      }
      return coanaResult
    }

    // Coana writes the facts file relative to the scan `cwd` (it is spawned
    // with `cwd` above), so resolve the read path against `cwd` too. Reading
    // the bare relative path would resolve against `process.cwd()` and miss
    // the file whenever `cwd !== process.cwd()` (e.g. `--cwd <dir>`), silently
    // dropping the full application reachability scan id and skipping finalize downstream.
    const resolvedReportPath = path.resolve(cwd, outputFilePath)

    return {
      ok: true,
      data: {
        // Use the actual output filename for the scan. Keep this `cwd`-relative
        // so the upload (which relativizes against `cwd`) and the post-success
        // unlink (`path.resolve(cwd, reachabilityReport)`) keep working.
        reachabilityReport: outputFilePath,
        tier1ReachabilityScanId:
          extractTier1ReachabilityScanId(resolvedReportPath),
      },
    }
  } finally {
    // Best-effort cleanup of the temp sidecar.
    if (sidecarPath) {
      try {
        await fs.unlink(sidecarPath)
      } catch {
        // File may already be gone or unwritable.
      }
    }
  }
}

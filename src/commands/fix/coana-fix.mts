import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  createFixRemote,
  pushFixBranch,
  readFixRemoteBranch,
  resetFixCheckout,
  withFixCheckout,
} from './checkout.mts'
import {
  checkCiEnvVars,
  getCiEnvInstructions,
  getFixEnv,
} from './env-helpers.mts'
import { generateSocketFactsForFix } from './generated-socket-facts.mts'
import { getSocketFixBranchName, getSocketFixCommitMessage } from './git.mts'
import { getSocketFixPrs, openSocketFixPr } from './pull-request.mts'
import {
  DOT_SOCKET_DOT_FACTS_JSON,
  FLAG_DRY_RUN,
  GQL_PR_STATE_OPEN,
} from '../../constants.mts'
import { handleApiCall } from '../../utils/api.mts'
import { joinAnd } from '../../utils/arrays.mts'
import { spawnCoana } from '../../utils/coana/release.mts'
import {
  isReachabilityReportPath,
  isSocketFactsFile,
  useOnlySocketFactsArtifactsFlags,
} from '../../utils/coana.mts'
import { findSocketYmlSync } from '../../utils/config.mts'
import { errorMessage } from '../../utils/errors.mts'
import { readJsonSync, withTmpDir } from '../../utils/fs.mts'
import {
  gitCommit,
  gitUnstagedModifiedFiles,
  gitUntrackedFiles,
} from '../../utils/git.mts'
import { enablePrAutoMerge, fetchGhsaDetails } from '../../utils/github.mts'
import { logger } from '../../utils/logger.mts'
import { getPackageFilesForScan } from '../../utils/path-resolve.mts'
import { setupSdk } from '../../utils/sdk.mts'
import { excludePathToScanIgnores } from '../scan/exclude-paths.mts'
import { fetchSupportedScanFileNames } from '../scan/fetch-supported-scan-file-names.mts'
import { withoutDiscardedFacts } from '../scan/run-dynamic-sbom-inference.mts'
import { assertSubmittedFilesInsideRoot } from '../scan/submitted-files-artifacts.mts'

import type { FixCheckout, FixRemote } from './checkout.mts'
import type { FixEnv } from './env-helpers.mts'
import type { GeneratedSocketFacts } from './generated-socket-facts.mts'
import type { FixConfig } from './types.mts'
import type { CResult } from '../../types.mts'
import type { PURL_Type } from '../../utils/ecosystem.mts'
import type { RepoInfo } from '../../utils/git.mts'
import type { Spinner } from '../../utils/spinner.mts'
import type { DynamicSbomInference } from '../scan/reachability-flags.mts'

type DiscoverGhsaIdsOptions = {
  coanaVersion?: string | undefined
  cwd?: string | undefined
  ecosystems?: PURL_Type[] | undefined
  factsFlags?: string[] | undefined
  packageManagers?: string[] | undefined
  silence?: boolean | undefined
  spinner?: Spinner | undefined
}

type StructuredDiscoveryResult = {
  ghsaIds?: unknown
  artifactCount?: unknown
  filteredArtifactCount?: unknown
}

async function readStructuredDiscoveryResult(
  outputFile: string,
  silence: boolean,
): Promise<CResult<string[]>> {
  let raw: string
  try {
    raw = await fs.readFile(outputFile, 'utf8')
  } catch {
    return {
      ok: false,
      message: 'Coana did not write a vulnerability discovery result file',
      cause: `Expected \`find-vulnerabilities --output-file\` to create ${outputFile}.`,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      message:
        'Could not parse the vulnerability discovery result written by Coana',
      cause: `Expected JSON in ${outputFile}, got:\n  ${raw.slice(0, 500)}`,
    }
  }

  if (parsed === null || typeof parsed !== 'object') {
    return {
      ok: false,
      message: 'Coana wrote an unexpected vulnerability discovery result',
      cause: `Expected a JSON object with a ghsaIds string array, got:\n  ${raw.slice(0, 500)}`,
    }
  }

  const { artifactCount, ghsaIds } = parsed as StructuredDiscoveryResult
  if (!Array.isArray(ghsaIds) || ghsaIds.some(id => typeof id !== 'string')) {
    return {
      ok: false,
      message: 'Coana wrote an unexpected vulnerability discovery result',
      cause: `Expected a JSON object with a ghsaIds string array, got:\n  ${raw.slice(0, 500)}`,
    }
  }

  // Zero artifacts means the backend resolved nothing — suspicious when
  // manifests were uploaded, so warn even though discovery itself succeeded.
  if (artifactCount === 0 && !silence) {
    logger.warn(
      'The Socket backend resolved 0 artifacts, so vulnerability discovery may be incomplete.',
    )
  }

  return { ok: true, data: ghsaIds }
}

/**
 * Discovers GHSA IDs by running coana without applying fixes.
 * Returns a list of GHSA IDs, optionally limited.
 */
async function discoverGhsaIds(
  orgSlug: string,
  tarHash: string,
  options?: DiscoverGhsaIdsOptions | undefined,
): Promise<CResult<string[]>> {
  const {
    cwd = process.cwd(),
    ecosystems,
    factsFlags = [],
    packageManagers,
    silence = false,
    spinner,
  } = {
    __proto__: null,
    ...options,
  } as DiscoverGhsaIdsOptions

  // Coana writes a structured JSON result ({ ghsaIds, artifactCount,
  // filteredArtifactCount }) via --output-file (available since coana 15.9.7,
  // older than the pinned @coana-tech/cli version).
  const outputFile = path.join(
    os.tmpdir(),
    `socket-fix-discovery-${randomUUID()}.json`,
  )

  const foundCResult = await spawnCoana(
    [
      'find-vulnerabilities',
      cwd,
      '--manifests-tar-hash',
      tarHash,
      '--output-file',
      outputFile,
      ...(ecosystems?.length ? ['--purl-types', ...ecosystems] : []),
      ...(packageManagers?.length
        ? ['--package-managers', ...packageManagers]
        : []),
      ...factsFlags,
    ],
    orgSlug,
    {
      cwd,
      coanaVersion: options?.coanaVersion,
      silence,
      spinner,
      stdio: 'pipe',
    },
  )

  if (!foundCResult.ok) {
    await fs.rm(outputFile, { force: true }).catch(() => {})
    return foundCResult
  }

  try {
    return await readStructuredDiscoveryResult(outputFile, silence)
  } finally {
    await fs.rm(outputFile, { force: true }).catch(() => {})
  }
}

type GitWorkingTreeChanges = {
  modified: string[]
  untracked: string[]
}

async function gitWorkingTreeChanges(
  cwd: string,
): Promise<GitWorkingTreeChanges> {
  const { 0: modifiedCResult, 1: untrackedCResult } = await Promise.all([
    gitUnstagedModifiedFiles(cwd),
    gitUntrackedFiles(cwd),
  ])
  if (!modifiedCResult.ok || !untrackedCResult.ok) {
    throw new Error('Could not read the changes in the Socket Fix checkout.')
  }
  return {
    modified: modifiedCResult.data,
    untracked: untrackedCResult.data,
  }
}

// Coana's modifiedFiles may under-report; untracked files still need it or a
// manifest name, so build output in repos without a .gitignore stays out.
function selectFixedFiles(
  before: GitWorkingTreeChanges,
  after: GitWorkingTreeChanges,
  writtenFiles: Set<string> | undefined,
  scanBaseNames: Set<string>,
): string[] {
  const dirtyBefore = new Set([...before.modified, ...before.untracked])
  const isFromFix = (relPath: string) =>
    !!writtenFiles?.has(relPath) || !dirtyBefore.has(relPath)
  return [
    ...after.modified.filter(isFromFix),
    ...after.untracked.filter(
      relPath =>
        isFromFix(relPath) &&
        (!!writtenFiles?.has(relPath) ||
          scanBaseNames.has(path.basename(relPath))),
    ),
  ]
}

function readWrittenFiles(outputFile: string): Set<string> | undefined {
  const result = readJsonSync(outputFile, { throws: false }) as
    | { modifiedFiles?: unknown }
    | null
    | undefined
  const files = result?.modifiedFiles
  return Array.isArray(files) && files.every(f => typeof f === 'string')
    ? new Set(files)
    : undefined
}

type CoanaFixResult = CResult<{ fixedAll: boolean; ghsaDetails: unknown[] }>

// Coana exits with this code after writing an --output-file that lists computed fixes it left unapplied.
// Local mode exits with it too, so automation can tell unapplied fixes from a failed run.
const COANA_FIXES_NOT_APPLIED_EXIT_CODE = 5

type NotAppliedFix = {
  ghsa: string
  purl: string
  fixedVersion: string
  reason: string
}

function isFixesNotAppliedExit(result: CResult<unknown>): boolean {
  return (
    !result.ok &&
    (result.data as any)?.code === COANA_FIXES_NOT_APPLIED_EXIT_CODE
  )
}

function readNotAppliedFixes(fixesResultJson: unknown): NotAppliedFix[] {
  const notApplied = (fixesResultJson as { notApplied?: unknown } | null)
    ?.notApplied
  return Array.isArray(notApplied) ? (notApplied as NotAppliedFix[]) : []
}

function formatNotAppliedFixes(notApplied: NotAppliedFix[]): string {
  return notApplied
    .map(f => `  ${f.ghsa}: ${f.purl} -> ${f.fixedVersion}: ${f.reason}`)
    .join('\n')
}

type GeneratedSocketFactsSlot = {
  dynamicSbomInference: DynamicSbomInference
  generated?: GeneratedSocketFacts | undefined
  tmpDir: string
}

type CiFixCheckout = {
  baseBranch: string
  checkout: FixCheckout
  gitEmail: string
  gitUser: string
  remote: FixRemote
  repo: RepoInfo
}

export async function coanaFix(fixConfig: FixConfig): Promise<CoanaFixResult> {
  const { applyFixes, cwd } = fixConfig
  let fixEnv: FixEnv
  try {
    fixEnv = await getFixEnv(cwd)
  } catch (error) {
    return { ok: false, message: errorMessage(error) }
  }
  if (!fixEnv.isCi) {
    return await coanaFixWithFacts(fixConfig)
  }
  if (!applyFixes) {
    return {
      ok: false,
      message: '--no-apply-fixes is only available in local mode.',
      cause: 'Run Socket Fix locally to preview upgrades.',
    }
  }
  const { baseBranch, gitEmail, gitUser, githubToken, repoInfo: repo } = fixEnv
  if (!repo || !githubToken) {
    return {
      ok: false,
      message: 'Socket Fix in CI requires a GitHub origin and token.',
    }
  }

  try {
    const remote = createFixRemote(repo, githubToken)
    return await withFixCheckout(
      cwd,
      async checkout =>
        await coanaFixWithFacts(
          { ...fixConfig, cwd: checkout.cwd },
          { baseBranch, checkout, gitEmail, gitUser, remote, repo },
        ),
    )
  } catch (error) {
    return { ok: false, message: errorMessage(error) }
  } finally {
    if (!fixConfig.silence) {
      fixConfig.spinner?.stop()
    }
  }
}

async function coanaFixWithFacts(
  fixConfig: FixConfig,
  ci?: CiFixCheckout,
): Promise<CoanaFixResult> {
  const { dynamicSbomInference } = fixConfig
  if (!dynamicSbomInference) {
    return await runCoanaFix(fixConfig, undefined, ci)
  }
  return await withTmpDir('socket-fix-facts-', async tmpDir => {
    const slot: GeneratedSocketFactsSlot = { dynamicSbomInference, tmpDir }
    try {
      return await runCoanaFix(fixConfig, slot, ci)
    } finally {
      await slot.generated?.remove()
    }
  })
}

async function runCoanaFix(
  fixConfig: FixConfig,
  factsSlot: GeneratedSocketFactsSlot | undefined,
  ci: CiFixCheckout | undefined,
): Promise<CoanaFixResult> {
  const {
    all,
    allowOverrides,
    applyFixes,
    autopilot,
    coanaVersion,
    cwd,
    debug,
    disableExternalToolChecks,
    disableMajorUpdates,
    ecosystems,
    exclude,
    excludePaths,
    ghsas,
    include,
    minimumReleaseAge,
    orgSlug,
    outputFile,
    packageManagers,
    prLimit,
    showAffectedDirectDependencies,
    silence,
    spinner,
  } = fixConfig

  if (!silence) {
    spinner?.start()
  }

  const sockSdkCResult = await setupSdk()
  if (!sockSdkCResult.ok) {
    return sockSdkCResult
  }

  const sockSdk = sockSdkCResult.data

  const supportedFilesCResult = await fetchSupportedScanFileNames({
    orgSlug,
    spinner: silence ? undefined : spinner,
    silence,
  })
  if (!supportedFilesCResult.ok) {
    return supportedFilesCResult
  }

  const supportedFiles = supportedFilesCResult.data

  // Load socket.yml to respect projectIgnorePaths when collecting files.
  const socketYmlResult = findSocketYmlSync(cwd)
  const socketConfig = socketYmlResult.ok
    ? socketYmlResult.data?.parsed
    : undefined

  // Expand user-supplied `--exclude-paths` patterns into the fast-glob ignore
  // form so manifest discovery skips them. Without this an unreadable
  // subdirectory (e.g. a postgres `pgdata` owned by another uid) would crash
  // `socket fix` before coana is even invoked.
  const additionalIgnores = excludePaths.length
    ? excludePaths.flatMap(excludePathToScanIgnores)
    : undefined
  // Forward --exclude-paths to coana's workspace filter too, so a workspace
  // matching the pattern is also skipped during fix application even when
  // its manifest somehow made it into the upload (e.g. picked up via a
  // sibling manifest's references). --exclude stays separate as a hidden
  // legacy escape hatch for the narrower "fix-application only" semantic.
  const coanaExcludePatterns = [...exclude, ...excludePaths]
  const findScanFilepaths = async () =>
    (
      await getPackageFilesForScan(['.'], supportedFiles, {
        additionalIgnores,
        config: socketConfig,
        cwd,
      })
    ).filter(
      p =>
        !isReachabilityReportPath(p, {
          cwd,
          outputPath: DOT_SOCKET_DOT_FACTS_JSON,
        }),
    )
  let scanFilepaths = await findScanFilepaths()
  if (factsSlot) {
    if (!silence) {
      spinner?.stop()
      logger.info('Generating Socket facts for each build ...')
    }
    const generated = await generateSocketFactsForFix({
      context: { coanaVersion, orgSlug, silence },
      cwd,
      excludePaths,
      existingPaths: scanFilepaths.filter(isSocketFactsFile),
      findFactsPaths: async () =>
        (await findScanFilepaths()).filter(isSocketFactsFile),
      ...factsSlot.dynamicSbomInference,
      tmpDir: factsSlot.tmpDir,
    })
    factsSlot.generated = generated
    if (generated) {
      scanFilepaths = await withoutDiscardedFacts(
        scanFilepaths,
        generated.discardedPaths,
      )
      const known = new Set(scanFilepaths)
      scanFilepaths.push(...generated.paths.filter(p => !known.has(p)))
    }
    if (!silence) {
      spinner?.start()
    }
  }
  const sidecarFile = factsSlot?.generated?.sidecarFile
  // Discovery reads the artifacts resolved by the facts files.
  // Applying a fix also reads the saved state for each build root.
  const discoveryFlags = factsSlot?.generated
    ? useOnlySocketFactsArtifactsFlags(factsSlot.generated.factsOnlyTypes)
    : []
  const factsFlags = [
    ...discoveryFlags,
    ...(sidecarFile ? ['--socket-facts-sidecar', sidecarFile] : []),
  ]
  try {
    await assertSubmittedFilesInsideRoot(scanFilepaths, cwd)
  } catch (error) {
    return {
      ok: false,
      message: 'Refusing to upload manifests',
      cause: errorMessage(error),
    }
  }
  const uploadCResult = await handleApiCall(
    sockSdk.uploadManifestFiles(orgSlug, scanFilepaths, {
      pathsRelativeTo: cwd,
    }),
    {
      description: 'upload manifests',
      spinner,
      silence,
    },
  )

  if (!uploadCResult.ok) {
    return uploadCResult
  }

  const tarHash: string = (uploadCResult as any).data.tarHash
  if (!tarHash) {
    if (!silence) {
      spinner?.stop()
    }
    return {
      ok: false,
      message:
        'No tar hash returned from Socket API upload-manifest-files endpoint',
      data: uploadCResult.data,
    }
  }

  const shouldDiscoverGhsaIds = all || !ghsas.length

  if (!ci) {
    // In local mode, if neither --all nor --id is provided, show deprecation warning.
    if (!silence && shouldDiscoverGhsaIds && !all) {
      logger.warn(
        'Implicit --all is deprecated in local mode and will be removed in a future release. Please use --all explicitly.',
      )
    }

    // Inform user about local mode when fixes will be applied.
    if (!silence && applyFixes && ghsas.length) {
      const envCheck = checkCiEnvVars()
      if (envCheck.present.length) {
        // Some CI vars are set but not all - show what's missing.
        if (envCheck.missing.length) {
          logger.info(
            'Running in local mode - fixes will be applied directly to your working directory.\n' +
              `Missing environment variables for PR creation: ${joinAnd(envCheck.missing)}`,
          )
        }
      } else {
        // No CI vars are present - show general local mode message.
        logger.info(
          'Running in local mode - fixes will be applied directly to your working directory.\n' +
            getCiEnvInstructions(),
        )
      }
    }

    // In local mode, process all discovered/provided IDs (no limit).
    let ids: string[]
    if (shouldDiscoverGhsaIds) {
      const discoverCResult = await discoverGhsaIds(orgSlug, tarHash, {
        coanaVersion,
        cwd,
        ecosystems,
        factsFlags: discoveryFlags,
        packageManagers,
        silence,
        spinner,
      })
      if (!discoverCResult.ok) {
        if (!silence) {
          spinner?.stop()
        }
        return discoverCResult
      }
      ids = discoverCResult.data
    } else {
      ids = ghsas
    }

    if (ids.length === 0) {
      if (!silence) {
        spinner?.stop()
      }
      return { ok: true, data: { fixedAll: false, ghsaDetails: [] } }
    }

    // Create a temporary file for the output.
    const tmpDir = os.tmpdir()
    const tmpFile = path.join(tmpDir, `socket-fix-${randomUUID()}.json`)

    try {
      const fixCResult = await spawnCoana(
        [
          'compute-fixes-and-upgrade-purls',
          cwd,
          '--manifests-tar-hash',
          tarHash,
          '--apply-fixes-to',
          ...ids,
          ...(fixConfig.rangeStyle
            ? ['--range-style', fixConfig.rangeStyle]
            : []),
          ...(minimumReleaseAge
            ? ['--minimum-release-age', minimumReleaseAge]
            : []),
          ...(include.length ? ['--include', ...include] : []),
          ...(coanaExcludePatterns.length
            ? ['--exclude', ...coanaExcludePatterns]
            : []),
          ...(ecosystems.length ? ['--purl-types', ...ecosystems] : []),
          ...(packageManagers.length
            ? ['--package-managers', ...packageManagers]
            : []),
          ...factsFlags,
          ...(!applyFixes ? [FLAG_DRY_RUN] : []),
          '--output-file',
          tmpFile,
          ...(debug ? ['--debug'] : []),
          ...(disableExternalToolChecks
            ? ['--disable-external-tool-checks']
            : []),
          ...(disableMajorUpdates ? ['--disable-major-updates'] : []),
          ...(allowOverrides ? ['--allow-overrides'] : []),
          ...(showAffectedDirectDependencies
            ? ['--show-affected-direct-dependencies']
            : []),
          ...fixConfig.unknownFlags,
        ],
        fixConfig.orgSlug,
        {
          coanaVersion,
          cwd,
          silence,
          spinner,
          stdio: silence ? 'pipe' : 'inherit',
        },
      )

      if (!silence) {
        spinner?.stop()
      }

      if (!fixCResult.ok && !isFixesNotAppliedExit(fixCResult)) {
        return fixCResult
      }

      // Read the temporary file to get the actual fixes result.
      const fixesResultJson = readJsonSync(tmpFile, { throws: false }) as
        | { type?: string; fixes?: Record<string, unknown> }
        | null
        | undefined

      // Copy to outputFile if provided.
      if (outputFile) {
        if (!silence) {
          logger.info(`Copying fixes result to ${outputFile}`)
        }
        const tmpContent = await fs.readFile(tmpFile, 'utf8')
        await fs.writeFile(outputFile, tmpContent, 'utf8')
      }

      const ghsaDetails = fixesResultJson ? [fixesResultJson] : []
      const notApplied = readNotAppliedFixes(fixesResultJson)
      if (!fixCResult.ok || notApplied.length) {
        return {
          ok: false,
          code: COANA_FIXES_NOT_APPLIED_EXIT_CODE,
          message:
            fixesResultJson?.type === 'no-fixes-applied'
              ? 'No computed fixes were applied'
              : 'Some computed fixes were not applied',
          cause: formatNotAppliedFixes(notApplied),
          data: { fixedAll: false, ghsaDetails },
        }
      }

      return {
        ok: true,
        data: { fixedAll: true, ghsaDetails },
      }
    } finally {
      // Clean up the temporary file.
      try {
        await fs.unlink(tmpFile)
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  // Adjust the limit using the current open PRs.
  const { owner, repo } = ci.repo
  let adjustedPrLimit: number
  try {
    const open = await getSocketFixPrs(owner, repo, {
      fresh: true,
      states: GQL_PR_STATE_OPEN,
    })
    adjustedPrLimit = Math.max(0, prLimit - open.length)
  } catch {
    return {
      ok: false,
      message: 'Could not count open Socket Fix pull requests.',
      cause: 'Check GitHub access and try again.',
    }
  }
  if (!adjustedPrLimit) {
    return { ok: true, data: { fixedAll: false, ghsaDetails: [] } }
  }

  let ids = ghsas
  if (shouldDiscoverGhsaIds) {
    const discoverCResult = await discoverGhsaIds(orgSlug, tarHash, {
      coanaVersion,
      cwd,
      ecosystems,
      factsFlags: discoveryFlags,
      packageManagers,
      silence,
      spinner,
    })
    if (!discoverCResult.ok) {
      return discoverCResult
    }
    ids = discoverCResult.data
  }
  ids = [...new Set(ids)].slice(0, adjustedPrLimit)
  if (!ids.length) {
    return { ok: true, data: { fixedAll: false, ghsaDetails: [] } }
  }

  const ghsaDetails = await fetchGhsaDetails(ids)
  const scanBaseNames = new Set(scanFilepaths.map(p => path.basename(p)))
  const ghsaFixResults: unknown[] = []
  const failures: string[] = []
  const incompleteFixes: string[] = []
  let openedPrs = 0
  const findOpenFixPr = async (ghsaId: string) =>
    (
      await getSocketFixPrs(owner, repo, {
        fresh: true,
        ghsaId,
        states: GQL_PR_STATE_OPEN,
      })
    )[0]

  for (const [index, ghsaId] of ids.entries()) {
    const branch = getSocketFixBranchName(ghsaId)
    // Only the CLI-owned checkout is reset. Rehydrate generated facts after
    // the reset so every run starts from the same source and build state.
    if (index) {
      // eslint-disable-next-line no-await-in-loop
      await resetFixCheckout(ci.checkout)
      // eslint-disable-next-line no-await-in-loop
      await factsSlot?.generated?.restore()
    }

    // Create a temporary file for Coana output.
    const tmpDir = os.tmpdir()
    const tmpFile = path.join(
      tmpDir,
      `socket-fix-${ghsaId}-${randomUUID()}.json`,
    )

    try {
      // eslint-disable-next-line no-await-in-loop
      const previousRevision = await readFixRemoteBranch(ci.remote, branch, cwd)
      // eslint-disable-next-line no-await-in-loop
      const existing = await findOpenFixPr(ghsaId)
      if (existing) {
        if (!silence) {
          logger.info(
            `PR #${existing.number} already exists for ${ghsaId}, skipping.`,
          )
        }
        continue
      }

      // eslint-disable-next-line no-await-in-loop
      const changesBefore = await gitWorkingTreeChanges(cwd)
      // Apply fix for single GHSA ID.
      // eslint-disable-next-line no-await-in-loop
      const fixCResult = await spawnCoana(
        [
          'compute-fixes-and-upgrade-purls',
          cwd,
          '--manifests-tar-hash',
          tarHash,
          '--apply-fixes-to',
          ghsaId,
          ...(fixConfig.rangeStyle
            ? ['--range-style', fixConfig.rangeStyle]
            : []),
          ...(minimumReleaseAge
            ? ['--minimum-release-age', minimumReleaseAge]
            : []),
          ...(include.length ? ['--include', ...include] : []),
          ...(coanaExcludePatterns.length
            ? ['--exclude', ...coanaExcludePatterns]
            : []),
          ...(ecosystems.length ? ['--purl-types', ...ecosystems] : []),
          ...(packageManagers.length
            ? ['--package-managers', ...packageManagers]
            : []),
          ...factsFlags,
          ...(debug ? ['--debug'] : []),
          ...(disableExternalToolChecks
            ? ['--disable-external-tool-checks']
            : []),
          ...(disableMajorUpdates ? ['--disable-major-updates'] : []),
          ...(allowOverrides ? ['--allow-overrides'] : []),
          ...(showAffectedDirectDependencies
            ? ['--show-affected-direct-dependencies']
            : []),
          '--output-file',
          tmpFile,
          ...fixConfig.unknownFlags,
        ],
        fixConfig.orgSlug,
        {
          coanaVersion,
          cwd,
          silence,
          spinner,
          stdio: silence ? 'pipe' : 'inherit',
        },
      )

      const partial = isFixesNotAppliedExit(fixCResult)
      if (!fixCResult.ok && !partial) {
        failures.push(`${ghsaId}: ${errorMessage(fixCResult)}`)
        continue
      }
      const detailsJson = readJsonSync(tmpFile, { throws: false })
      const notApplied = readNotAppliedFixes(detailsJson)
      if (partial || notApplied.length) {
        const warning =
          `${ghsaId}: Some computed fixes were not applied. ${formatNotAppliedFixes(notApplied)}`.trimEnd()
        incompleteFixes.push(warning)
        if (!silence) {
          logger.warn(warning)
        }
      }

      const modifiedFiles = selectFixedFiles(
        changesBefore,
        // eslint-disable-next-line no-await-in-loop
        await gitWorkingTreeChanges(cwd),
        readWrittenFiles(tmpFile),
        scanBaseNames,
      )
      if (!modifiedFiles.length) {
        continue
      }
      const details = ghsaDetails.get(ghsaId)
      // eslint-disable-next-line no-await-in-loop
      const committed = await gitCommit(
        getSocketFixCommitMessage(ghsaId, details),
        modifiedFiles,
        { cwd, email: ci.gitEmail, user: ci.gitUser },
      )
      if (!committed) {
        failures.push(`${ghsaId}: Could not commit the changes.`)
        continue
      }

      // Coana can run long enough for another run to open a PR on this branch.
      // eslint-disable-next-line no-await-in-loop
      const openedDuringFix = previousRevision && (await findOpenFixPr(ghsaId))
      if (openedDuringFix) {
        if (!silence) {
          logger.info(
            `PR #${openedDuringFix.number} already exists for ${ghsaId}, skipping.`,
          )
        }
        continue
      }
      // eslint-disable-next-line no-await-in-loop
      await pushFixBranch(ci.remote, branch, cwd, previousRevision)
      // eslint-disable-next-line no-await-in-loop
      const prResult = await openSocketFixPr(owner, repo, branch, [ghsaId], {
        baseBranch: ci.baseBranch,
        cwd,
        ghsaDetails,
      })
      if (!prResult.ok) {
        if (prResult.reason === 'already_exists') {
          if (!silence) {
            logger.info(`A pull request already exists for ${ghsaId}.`)
          }
        } else {
          const reason =
            prResult.reason === 'validation_error'
              ? prResult.details
              : errorMessage(prResult.error)
          failures.push(`${ghsaId}: Could not open a pull request. ${reason}`)
        }
        // An API error can arrive after the PR exists. Keep the pushed branch
        // and let the next run confirm its status before touching the branch.
        continue
      }

      openedPrs += 1
      const { data } = prResult.pr
      if (detailsJson && typeof detailsJson === 'object') {
        ghsaFixResults.push({
          ...(detailsJson as object),
          pullRequestLink: data.html_url,
          pullRequestNumber: data.number,
        })
      }
      const prRef = `PR #${data.number}`
      if (!silence) {
        logger.success(`Opened ${prRef} for ${ghsaId}.`)
      }
      if (autopilot) {
        // eslint-disable-next-line no-await-in-loop
        const { details: reason, enabled } = await enablePrAutoMerge(data)
        if (!silence) {
          if (enabled) {
            logger.info(`Auto-merge enabled for ${prRef}.`)
          } else {
            logger.error(
              `Failed to enable auto-merge for ${prRef}${
                reason
                  ? `:\n${reason.map(line => ` - ${line}`).join('\n')}`
                  : '.'
              }`,
            )
          }
        }
      }
    } catch (error) {
      failures.push(`${ghsaId}: ${errorMessage(error)}`)
    } finally {
      // eslint-disable-next-line no-await-in-loop
      await fs.unlink(tmpFile).catch(() => {})
    }
  }

  const problems = [...failures, ...incompleteFixes]
  const data = {
    fixedAll: openedPrs > 0 && !problems.length,
    ghsaDetails: ghsaFixResults,
  }
  return failures.length || (!openedPrs && incompleteFixes.length)
    ? {
        ok: false,
        code: failures.length ? 1 : COANA_FIXES_NOT_APPLIED_EXIT_CODE,
        message: 'Socket Fix did not complete every requested fix.',
        cause: problems.join('\n'),
        data,
      }
    : { ok: true, data }
}

import { stat } from 'node:fs/promises'
import path from 'node:path'

import micromatch from 'micromatch'

import { joinAnd, joinOr } from '../../utils/arrays.mts'
import { isFactsOnlyTypes } from '../../utils/coana.mts'
import { InputError } from '../../utils/errors.mts'
import { realpathOrResolved } from '../../utils/fs.mts'
import { logger } from '../../utils/logger.mts'
import { isPathInsideDir } from '../../utils/socket-json-paths.mts'
import {
  generateRecursiveManifests,
  isContinuable,
  unskippedFailures,
} from '../manifest/generate-recursive-manifests.mts'
import {
  DSI_SETUP_COMMAND,
  coanaReadsFacts,
} from '../manifest/run-manifest-facts.mts'
import {
  PURL_TYPE_BY_TOOL,
  buildToolLabelsFor,
} from '../manifest/scripts/build-tool.mts'

import type { ReachabilityFallback } from './output-create-new-scan.mts'
import type { DynamicSbomInference } from './reachability-flags.mts'
import type { FactsOnlyTypes } from '../../utils/coana.mts'
import type { RecursiveManifestOutcome } from '../manifest/generate-recursive-manifests.mts'
import type {
  CommandHints,
  SocketFactsContext,
} from '../manifest/run-manifest-facts.mts'

const NO_FACTS =
  'No build root produced Socket facts, which reachability analysis with --dynamic-sbom-inference needs'

const DSI_SETTINGS_DOCS_URL =
  'https://github.com/SocketDev/socket-cli/blob/v1.x/docs/dynamic-sbom-inference-settings.md'

export type DynamicSbomInferenceResult = {
  // Facts files of dropped runs, which the scan must not collect.
  discardedFactsPaths: string[]
  // Each discovered build root's purl type, generated or not: Coana takes
  // these types' artifacts only from facts files.
  factsOnlyTypes: FactsOnlyTypes
  factsPaths: string[]
  // Whether the run went on past a build root that failed.
  leftOutFailed: boolean
  // Why reachability analysis cannot run, for a caller that falls back to a
  // regular scan instead.
  withoutFacts?: ReachabilityFallback | undefined
}

// Coana takes the discovered ecosystems' artifacts only from facts files, so a
// build root without them is one it leaves out.
function checkFactsForCoana(
  outcomes: RecursiveManifestOutcome[],
  forReachability: boolean,
  hasFacts: boolean,
  fallsBackToRegularScan: boolean,
): ReachabilityFallback | undefined {
  const hasDisabled = outcomes.some(o => o.status === 'skippedDisabled')
  const hasFailed = outcomes.some(o => o.status === 'failed')
  // Coana (15.14.1) refuses a facts-only reachability run without any facts.
  if (forReachability && !hasFacts) {
    const remedies = [
      // A failure the run did not go on past has thrown already.
      ...(hasFailed
        ? [
            '- Fix the build roots whose builds failed, which --dynamic-sbom-inference-continue-on-resolution-errors left out (see the warnings above).',
          ]
        : []),
      ...(hasDisabled
        ? [
            `- Re-enable the builds that socket.json skips (\`${DSI_SETUP_COMMAND}\` walks you through it).`,
          ]
        : []),
      '- Or select other ecosystems with --dynamic-sbom-inference-ecosystems.',
      '- Or remove --dynamic-sbom-inference to analyze the manifest files as they are.',
    ].join('\n')
    if (fallsBackToRegularScan) {
      return { cause: remedies, message: NO_FACTS }
    }
    throw new InputError(`${NO_FACTS}.\n\n${remedies}`)
  }
  const leftOut = [
    ...(hasDisabled ? ['the build roots socket.json skips'] : []),
    ...(hasFailed
      ? ['the build roots that failed, with those they held back']
      : []),
  ]
  if (leftOut.length) {
    logger.warn(
      `The analysis leaves out ${joinAnd(leftOut)}: with --dynamic-sbom-inference, it takes their dependencies only from Socket facts.`,
    )
  }
  return undefined
}

// Whole-tree discovery follows symlinks. File and glob targets constrain
// uploaded manifests, but dynamic facts still need their enclosing build roots.
async function resolveDiscoveryDirectories(
  cwd: string,
  directories: readonly string[] | undefined,
): Promise<readonly string[] | undefined> {
  if (!directories?.length) {
    return directories
  }
  const absoluteCwd = path.resolve(cwd)
  if (
    directories.some(
      target => path.resolve(absoluteCwd, target) === absoluteCwd,
    )
  ) {
    return undefined
  }
  const needsWholeTree = await Promise.all(
    directories.map(async directory => {
      const target = path.resolve(absoluteCwd, directory)
      const info = await stat(target).catch(() => undefined)
      if (info?.isDirectory() && !isPathInsideDir(absoluteCwd, target)) {
        throw new InputError(
          `Build discovery target must stay inside the scan root. Got '${directory}'.`,
        )
      }
      return info ? !info.isDirectory() : micromatch.scan(directory).isGlob
    }),
  )
  return needsWholeTree.some(Boolean) ? undefined : directories
}

// Recursively discovers and generates Socket facts for every independent
// build root of the selected ecosystems under `cwd`. Without a work dir, the
// facts are only uploaded. Undefined when no build root was found, so the
// flag can be passed to every repository.
export async function runDynamicSbomInference({
  buildTimeout,
  context,
  continueOnResolutionErrors,
  cwd,
  directories,
  excludePaths,
  excludedEcosystems = [],
  fallsBackToRegularScan,
  hints,
  ignoreUnresolved,
  purlTypes: requestedTypes,
  skipTooling,
  workspaceScan = false,
}: DynamicSbomInference & {
  context: SocketFactsContext
  cwd: string
  directories?: readonly string[] | undefined
  excludedEcosystems?: readonly string[] | undefined
  excludePaths: string[]
  fallsBackToRegularScan: boolean
  hints: CommandHints
  workspaceScan?: boolean | undefined
}): Promise<DynamicSbomInferenceResult | undefined> {
  const purlTypes = requestedTypes.filter(
    type => !excludedEcosystems.includes(type),
  )
  if (!isFactsOnlyTypes(purlTypes)) {
    return undefined
  }
  const outcomes = await generateRecursiveManifests({
    buildTimeout,
    context: { ...context, continueOnResolutionErrors },
    cwd,
    // Workspace inputs are already validated directories. Keep that scope,
    // including an explicit workspace root, so discovery won't follow links.
    directories: workspaceScan
      ? directories
      : await resolveDiscoveryDirectories(cwd, directories),
    excludePaths,
    hints,
    ignoreUnresolved,
    purlTypes,
    skipTooling,
    verbose: false,
  })
  const factsOnlyTypes = [
    ...new Set(outcomes.map(o => PURL_TYPE_BY_TOOL[o.ecosystem])),
  ]
  if (!isFactsOnlyTypes(factsOnlyTypes)) {
    logger.info(
      `No ${joinOr(buildToolLabelsFor(purlTypes))} build root was found, so no Socket facts were generated.`,
    )
    return undefined
  }
  // Fail loud rather than silently proceed with a partial multi-root result:
  // matches handleManifestDynamicSbomInference's own check.
  const unskipped = unskippedFailures(outcomes)
  if (unskipped.length) {
    throw new InputError(
      [
        'One or more independent build roots failed to generate Socket facts; aborting (see the errors above).',
        '',
        `- To fix a build's settings or skip it, run \`${DSI_SETUP_COMMAND}\`.`,
        `- The settings are documented at ${DSI_SETTINGS_DOCS_URL}.`,
        ...(unskipped.some(isContinuable)
          ? [
              '- To leave out a build root whose own build fails and go on with the others, add --dynamic-sbom-inference-continue-on-resolution-errors.',
            ]
          : []),
      ].join('\n'),
    )
  }
  const factsPaths = outcomes
    .filter(o => o.status === 'generated')
    .map(o => o.factsPath!)
  const withoutFacts = coanaReadsFacts(context)
    ? checkFactsForCoana(
        outcomes,
        context.workDir?.purpose === 'reachability',
        !!factsPaths.length,
        fallsBackToRegularScan,
      )
    : undefined
  return {
    discardedFactsPaths: outcomes.flatMap(o =>
      o.discardedFactsPath ? [o.discardedFactsPath] : [],
    ),
    factsOnlyTypes,
    factsPaths,
    leftOutFailed: outcomes.some(o => o.status === 'failed'),
    withoutFacts,
  }
}

// What a scan's upload does with the build roots the run left out.
export function warnOfLeftOutManifests(uploadsOnlySboms: boolean): void {
  logger.warn(
    uploadsOnlySboms
      ? 'The scan leaves out the build roots that failed, with those they held back: with --reach-use-only-pregenerated-sboms, it uploads none of their manifest files.'
      : "The scan reads the manifest files of the build roots that failed, with those they held back, as it does without --dynamic-sbom-inference, except a file whose dependencies another build's Socket facts hold.",
  )
}

// `paths` without the facts files discovery discarded: each holds what was
// there before the scan, not a kept build's.
export async function withoutDiscardedFacts(
  paths: string[],
  discarded: readonly string[] | undefined,
): Promise<string[]> {
  if (!discarded?.length) {
    return paths
  }
  const names = new Set(discarded.map(p => path.basename(p)))
  const keys = new Set(discarded)
  const isDiscarded = await Promise.all(
    paths.map(
      async p =>
        names.has(path.basename(p)) && keys.has(await realpathOrResolved(p)),
    ),
  )
  return paths.filter((_, index) => !isDiscarded[index])
}

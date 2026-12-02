import path from 'node:path'

import { joinAnd, joinOr } from '../../utils/arrays.mts'
import { isFactsOnlyTypes } from '../../utils/coana.mts'
import { InputError } from '../../utils/errors.mts'
import { realpathOrResolved } from '../../utils/fs.mts'
import { logger } from '../../utils/logger.mts'
import { generateRecursiveManifests } from '../manifest/generate-recursive-manifests.mts'
import {
  DSI_SETUP_COMMAND,
  coanaReadsFacts,
} from '../manifest/run-manifest-facts.mts'
import {
  PURL_TYPE_BY_TOOL,
  buildToolLabelsFor,
} from '../manifest/scripts/build-tool.mts'

import type { DynamicSbomInference } from './reachability-flags.mts'
import type { FactsOnlyTypes } from '../../utils/coana.mts'
import type { RecursiveManifestOutcome } from '../manifest/generate-recursive-manifests.mts'
import type {
  CommandHints,
  SocketFactsContext,
} from '../manifest/run-manifest-facts.mts'

const DSI_SETTINGS_DOCS_URL =
  'https://github.com/SocketDev/socket-cli/blob/v1.x/docs/dynamic-sbom-inference-settings.md'

export type DynamicSbomInferenceResult = {
  // Facts files of dropped runs, which the scan must not collect.
  discardedFactsPaths: string[]
  // Each discovered build root's purl type, generated or not: Coana takes
  // these types' artifacts only from facts files. Undefined when no build
  // root was discovered.
  factsOnlyTypes: FactsOnlyTypes | undefined
  factsPaths: string[]
}

// Coana takes the discovered ecosystems' artifacts only from facts files, so a
// build root without them is one it leaves out.
function checkFactsForCoana(
  outcomes: RecursiveManifestOutcome[],
  forReachability: boolean,
  hasFacts: boolean,
): void {
  const hasDisabled = outcomes.some(o => o.status === 'skippedDisabled')
  const hasFailed = outcomes.some(o => o.status === 'failed')
  // Coana (15.14.1) refuses a facts-only reachability run without any facts.
  if (forReachability && !hasFacts) {
    throw new InputError(
      [
        'No build root produced Socket facts, which reachability analysis with --dynamic-sbom-inference needs.',
        '',
        ...(hasFailed
          ? ['- Fix the build roots that failed (see the errors above).']
          : []),
        ...(hasDisabled
          ? [
              `- Re-enable the builds that socket.json skips (\`${DSI_SETUP_COMMAND}\` walks you through it).`,
            ]
          : []),
        '- Or select other ecosystems with --dynamic-sbom-inference-ecosystems.',
        '- Or remove --dynamic-sbom-inference to analyze the manifest files as they are.',
      ].join('\n'),
    )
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
}

// Recursively discovers and generates Socket facts for every independent
// build root of the selected ecosystems under `cwd`. Without a work dir, the
// facts are only uploaded.
export async function runDynamicSbomInference({
  buildTimeout,
  context,
  cwd,
  excludePaths,
  hints,
  ignoreUnresolved,
  purlTypes,
  skipFailedBuilds,
}: DynamicSbomInference & {
  context: SocketFactsContext
  cwd: string
  excludePaths: string[]
  hints: CommandHints
}): Promise<DynamicSbomInferenceResult> {
  const outcomes = await generateRecursiveManifests({
    buildTimeout,
    context: { ...context, skipFailedBuilds },
    cwd,
    excludePaths,
    hints,
    ignoreUnresolved,
    purlTypes,
    verbose: false,
  })
  const factsOnlyTypes = [
    ...new Set(outcomes.map(o => PURL_TYPE_BY_TOOL[o.ecosystem])),
  ]
  // A repository without such builds is scanned as without the flag, so the
  // flag can be passed to every repository.
  if (!isFactsOnlyTypes(factsOnlyTypes)) {
    logger.info(
      `No ${joinOr(buildToolLabelsFor(purlTypes))} build root was found, so no Socket facts were generated.`,
    )
    return {
      discardedFactsPaths: [],
      factsOnlyTypes: undefined,
      factsPaths: [],
    }
  }
  // Fail loud rather than silently proceed with a partial multi-root result:
  // matches handleManifestDynamicSbomInference's own check.
  if (outcomes.some(o => o.status === 'failed' && !o.skipped)) {
    throw new InputError(
      [
        'One or more independent build roots failed to generate Socket facts; aborting (see the errors above).',
        '',
        `- To fix a build's settings or skip it, run \`${DSI_SETUP_COMMAND}\`.`,
        `- The settings are documented at ${DSI_SETTINGS_DOCS_URL}.`,
        ...(skipFailedBuilds
          ? []
          : [
              '- To leave out a build root whose build fails and go on with the others, add --dynamic-sbom-inference-skip-failed-builds.',
            ]),
      ].join('\n'),
    )
  }
  const factsPaths = outcomes
    .filter(o => o.status === 'generated')
    .map(o => o.factsPath!)
  if (coanaReadsFacts(context)) {
    checkFactsForCoana(
      outcomes,
      context.workDir?.purpose === 'reachability',
      !!factsPaths.length,
    )
  }
  return {
    discardedFactsPaths: outcomes.flatMap(o =>
      o.discardedFactsPath ? [o.discardedFactsPath] : [],
    ),
    factsOnlyTypes,
    factsPaths,
  }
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

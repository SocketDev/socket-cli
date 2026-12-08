import {
  generateRecursiveManifests,
  isContinuable,
  unskippedFailures,
} from './generate-recursive-manifests.mts'
import { outputManifestDynamicSbomInference } from './output-manifest-dynamic-sbom-inference.mts'
import { EXCLUDE_PATHS_FLAG } from './run-manifest-facts.mts'
import { FACTS_PURL_TYPES, buildToolLabelsFor } from './scripts/build-tool.mts'
import { joinOr } from '../../utils/arrays.mts'

import type { RecursiveManifestOutcome } from './generate-recursive-manifests.mts'
import type { BuildTimeout } from './run-manifest-facts.mts'
import type { CResult, OutputKind } from '../../types.mts'

export async function handleManifestDynamicSbomInference({
  buildTimeout,
  continueOnResolutionErrors,
  cwd,
  excludePaths,
  ignoreUnresolved,
  includeTooling,
  outputKind,
  verbose,
}: {
  buildTimeout: BuildTimeout | undefined
  continueOnResolutionErrors: boolean
  cwd: string
  excludePaths: string[]
  ignoreUnresolved?: boolean | undefined
  includeTooling?: boolean | undefined
  outputKind: OutputKind
  verbose: boolean
}): Promise<void> {
  const outcomes = await generateRecursiveManifests({
    buildTimeout,
    context: { continueOnResolutionErrors },
    cwd,
    excludePaths,
    ignoreUnresolved,
    includeTooling,
    hints: {
      excludePathsFlag: EXCLUDE_PATHS_FLAG,
      flags: new Set(['ignoreUnresolved', 'verbose']),
    },
    verbose,
  })

  const unskipped = unskippedFailures(outcomes)
  const result: CResult<RecursiveManifestOutcome[]> = unskipped.length
    ? {
        ok: false,
        code: 1,
        message: 'One or more build roots failed to generate Socket facts.',
        ...(unskipped.some(isContinuable)
          ? {
              cause:
                'To leave out a build root whose own build fails and go on with the others, add --continue-on-resolution-errors.',
            }
          : {}),
        data: outcomes,
      }
    : {
        ok: true,
        message: outcomes.some(o => o.status === 'failed')
          ? 'Left out the build roots that failed, with those they held back.'
          : outcomes.length
            ? undefined
            : `No ${joinOr(buildToolLabelsFor(FACTS_PURL_TYPES))} build root was found beneath the given directory.`,
        data: outcomes,
      }

  await outputManifestDynamicSbomInference(result, outputKind)
}

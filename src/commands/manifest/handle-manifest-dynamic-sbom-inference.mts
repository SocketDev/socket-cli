import { generateRecursiveManifests } from './generate-recursive-manifests.mts'
import { outputManifestDynamicSbomInference } from './output-manifest-dynamic-sbom-inference.mts'
import { EXCLUDE_PATHS_FLAG } from './run-manifest-facts.mts'

import type { RecursiveManifestOutcome } from './generate-recursive-manifests.mts'
import type { BuildTimeout } from './run-manifest-facts.mts'
import type { CResult, OutputKind } from '../../types.mts'

export async function handleManifestDynamicSbomInference({
  buildTimeout,
  cwd,
  excludePaths,
  ignoreUnresolved,
  outputKind,
  verbose,
}: {
  buildTimeout: BuildTimeout | undefined
  cwd: string
  excludePaths: string[]
  ignoreUnresolved?: boolean | undefined
  outputKind: OutputKind
  verbose: boolean
}): Promise<void> {
  const outcomes = await generateRecursiveManifests({
    buildTimeout,
    cwd,
    excludePaths,
    ignoreUnresolved,
    hints: {
      excludePathsFlag: EXCLUDE_PATHS_FLAG,
      flags: new Set(['ignoreUnresolved', 'verbose']),
    },
    verbose,
  })

  const result: CResult<RecursiveManifestOutcome[]> = !outcomes.length
    ? {
        ok: true,
        message:
          'No Gradle, sbt, Maven or .NET build root was found beneath the given directory.',
        data: outcomes,
      }
    : outcomes.some(o => o.status === 'failed')
      ? {
          ok: false,
          code: 1,
          message: 'One or more build roots failed to generate Socket facts.',
          data: outcomes,
        }
      : { ok: true, data: outcomes }

  await outputManifestDynamicSbomInference(result, outputKind)
}

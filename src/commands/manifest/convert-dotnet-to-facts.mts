import { findDotnetEntries } from './detect-manifest-actions.mts'
import { emptyMembership } from './discover-manifest-roots.mts'
import { buildUncoveredRoot } from './generate-recursive-manifests.mts'
import { failCommand } from '../../utils/fail-command.mts'
import { realpathOrResolved } from '../../utils/fs.mts'
import { logger } from '../../utils/logger.mts'

import type { EcosystemBuildConfig } from './generate-recursive-manifests.mts'
import type {
  BuildOptionHints,
  RunManifestFactsOutcome,
  SocketFactsContext,
} from './run-manifest-facts.mts'

// Generates `<entry>.socket.facts.json` for the given solution or project
// file, or for every solution and project at the top of `cwd`. A project a
// solution there already covers is not built again.
export async function convertDotnetToFacts({
  config,
  context,
  cwd,
  entryFile,
  excludeBase = cwd,
  excludePaths,
  hints,
}: {
  config: EcosystemBuildConfig
  context?: SocketFactsContext | undefined
  cwd: string
  // Builds only this file (relative to cwd) when set.
  entryFile?: string | undefined
  excludeBase?: string | undefined
  excludePaths?: string[] | undefined
  hints?: BuildOptionHints | undefined
}): Promise<RunManifestFactsOutcome> {
  const entries = entryFile ? [entryFile] : findDotnetEntries(cwd)
  if (!entries.length) {
    failCommand(
      `No .NET solution or project file found at \`${cwd}\` (expected a .sln, .slnx, .csproj, .fsproj or .vbproj file).`,
    )
    return null
  }
  const dir = await realpathOrResolved(cwd)
  const covered = emptyMembership()
  let last: RunManifestFactsOutcome
  for (const entry of entries) {
    // eslint-disable-next-line no-await-in-loop
    const outcome = await buildUncoveredRoot({
      config,
      context,
      covered,
      cwd,
      excludeBase,
      ecosystem: 'dotnet',
      excludePaths,
      hints,
      root: { dir, entryFile: entry },
    })
    if (outcome === 'covered') {
      if (config.verbose) {
        logger.info(`Skipping \`${entry}\`: earlier builds cover its projects.`)
      }
      continue
    }
    if (outcome === null) {
      return null
    }
    last = outcome ?? last
  }
  return last
}

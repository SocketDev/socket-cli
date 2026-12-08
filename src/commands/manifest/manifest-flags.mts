import type { MeowFlag, MeowFlags } from '../../flags.mts'

// Manifest-scoped variant of `../scan/reachability-flags.mts`'s
// `excludePathsFlag`: description avoids "scan"/reachability wording since
// these commands only ever generate a manifest/facts file.
export const excludePathsFlag: MeowFlags = {
  excludePaths: {
    type: 'string',
    isMultiple: true,
    description:
      'List of glob patterns to exclude from manifest/facts generation. Patterns are anchored micromatch globs matched relative to CWD (`--cwd` if set): `tests` matches only `<cwd>/tests`; use `**/tests` to match at any depth. Negation patterns (`!path`) are not supported. Accepts a comma-separated value or multiple flags. An excluded JVM build module or .NET project is not analysed as a project of its own, but where a project that is not excluded depends on it, its code is analysed as part of that project. A build module or project outside CWD cannot be excluded.',
  },
}

export function includeToolingFlag({
  overridesSocketJson = false,
  scope = '',
}: {
  overridesSocketJson?: boolean | undefined
  scope?: string | undefined
} = {}): MeowFlag {
  return {
    type: 'boolean',
    description: `${scope ? `${scope}: a` : 'A'}lso resolve the build's own tooling, such as build plugins or SDKs, and report it as development dependencies${overridesSocketJson ? "; overrides each build's socket.json setting" : ''}. Tooling that cannot be resolved counts as an unresolved dependency.`,
  }
}

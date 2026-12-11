import { InputError } from '../../utils/errors.mts'
import { camelToKebab } from '../../utils/strings.mts'

import type { MeowFlag, MeowFlags } from '../../flags.mts'

// Manifest-scoped variant of `../scan/reachability-flags.mts`'s
// `excludePathsFlag`: description avoids "scan"/reachability wording since
// these commands only ever generate a manifest/facts file.
export const excludePathsFlag: MeowFlags = {
  excludePaths: {
    type: 'string',
    isMultiple: true,
    description:
      'Skip paths under --cwd. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.',
  },
}

// The spellings the skip flags replace. Undeclared, so meow would otherwise
// ignore them.
export function rejectIncludeToolingFlags(
  flags: Record<string, unknown>,
  skipFlag = 'skipTooling',
): void {
  const given = ['includeTooling', 'dynamicSbomInferenceIncludeTooling'].find(
    name => flags[name] !== undefined,
  )
  if (given) {
    throw new InputError(
      `--${camelToKebab(given)} was removed: the build's own tooling is now resolved by default. Pass --${camelToKebab(skipFlag)} to leave it out.`,
    )
  }
}

export function skipToolingFlag({
  overridesSocketJson = false,
  scope = '',
}: {
  overridesSocketJson?: boolean | undefined
  scope?: string | undefined
} = {}): MeowFlag {
  return {
    type: 'boolean',
    description: `${scope ? scope + ': ' : ''}Skip build tools such as plugins and SDKs${overridesSocketJson ? '. Overrides socket.json' : ''}.`,
  }
}

export const gradleHelp = `Save Gradle dependencies in gradle.socket.facts.json (beta).
    Use the local gradlew and build settings when available.
    Missing dependencies stop the build unless you use --ignore-unresolved.
    Use --pom for one pom.xml per task. Some Gradle features may be lost.`

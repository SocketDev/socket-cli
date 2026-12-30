import { assertValidExcludePaths } from './exclude-paths.mts'
import {
  isOmittedReachValue,
  reachMemoryLimitToMb,
} from './reachability-units.mts'
import { COANA_CLI_VERSION, NPM } from '../../constants.mts'
import { joinAnd } from '../../utils/arrays.mts'
import { cmdFlagValueToArray } from '../../utils/cmd.mts'
import { isFactsOnlyTypes } from '../../utils/coana.mts'
import {
  getReachabilityEcosystemChoices,
  parseEcosystemChoices,
  parseReachEcosystems,
} from '../../utils/ecosystem.mts'
import { InputError } from '../../utils/errors.mts'
import { camelToKebab } from '../../utils/strings.mts'
import { skipToolingFlag } from '../manifest/manifest-flags.mts'
import {
  DEFAULT_BUILD_TIMEOUT_SECONDS,
  DEFAULT_COMPILE_BUILD_TIMEOUT_SECONDS,
} from '../manifest/run-manifest-facts.mts'
import {
  FACTS_PURL_TYPES,
  buildToolLabelsFor,
} from '../manifest/scripts/build-tool.mts'

import type { HandleCreateNewScanConfig } from './handle-create-new-scan.mts'
import type { MeowFlags } from '../../flags.mts'
import type { FactsOnlyTypes } from '../../utils/coana.mts'
import type { BuildTimeout } from '../manifest/run-manifest-facts.mts'

// Shared prefix so each command can append what the SBOMs are used for, which
// differs: reachability is optional on `scan create` and always on for
// `scan reach`.
export const DYNAMIC_SBOM_INFERENCE_DESCRIPTION =
  'Build a Socket facts SBOM per Gradle, sbt, Maven or .NET root.'

export const DSI_BUILD_TIMEOUT_KEY = 'dynamicSbomInferenceBuildTimeout'

export const MANIFEST_BUILD_TIMEOUT_KEY = 'buildTimeout'

const SECONDS_BY_UNIT: Record<string, number> = {
  __proto__: null,
  h: 3600,
  m: 60,
  s: 1,
} as unknown as Record<string, number>

const TIMEOUT_FORMAT =
  'a whole number of seconds (e.g. 1800), optionally followed by s, m or h'

// Meow leaves an unset flag undefined, and an unset list empty.
function isGiven(value: unknown): boolean {
  return Array.isArray(value)
    ? !!cmdFlagValueToArray(value).length
    : value !== undefined
}

// Takes what Coana's `parseAnalysisTimeoutSeconds` (packages/cli/src/internal/
// parse-cli-units.ts) takes for the --analysis-timeout that
// --reach-analysis-timeout is passed on as, short of numbers too large to
// send. The request carries whole seconds, so socket-cli parses the flag
// itself.
function parseTimeoutSeconds(flag: string, value: string): number {
  const match = /^(\d+)([a-zA-Z]*)$/.exec(value.trim())
  const unit = match ? (match[2] || 's').toLowerCase() : ''
  if (!match || !(unit in SECONDS_BY_UNIT)) {
    throw new InputError(
      `Invalid ${flag} value "${value}". Expected ${TIMEOUT_FORMAT}.`,
    )
  }
  const seconds = Number(match[1]) * SECONDS_BY_UNIT[unit]!
  if (!Number.isSafeInteger(seconds)) {
    throw new InputError(`${flag} value "${value}" is too large.`)
  }
  return seconds
}

// The flag, under its meow key, that sets each build root's build timeout.
export function buildTimeoutFlags(key: string, scope = ''): MeowFlags {
  const description = `set a time limit per build root (90s, 10m or 1h). Use 0 for no limit. Default: ${DEFAULT_BUILD_TIMEOUT_SECONDS}s, or ${DEFAULT_COMPILE_BUILD_TIMEOUT_SECONDS}s for reach with reachability.build set to "compile".`
  return {
    [key]: {
      type: 'string',
      description: scope
        ? `${scope}: ${description}`
        : `${description[0]!.toUpperCase()}${description.slice(1)}`,
    },
  }
}

export function parseBuildTimeout(
  flags: { [flag: string]: unknown },
  key: string,
): BuildTimeout | undefined {
  const flag = `--${camelToKebab(key)}`
  const raw = flags[key]
  if (raw === undefined) {
    return { flag, source: 'default' }
  }
  const seconds = parseTimeoutSeconds(flag, String(raw))
  return seconds ? { flag, seconds, source: 'flag' } : undefined
}

// Not in reachabilityFlags: they apply to a `scan create` without --reach too.
export const dynamicSbomInferenceFlags: MeowFlags = {
  ...buildTimeoutFlags(DSI_BUILD_TIMEOUT_KEY, 'With --dynamic-sbom-inference'),
  dynamicSbomInferenceContinueOnResolutionErrors: {
    type: 'boolean',
    description:
      'With --dynamic-sbom-inference, skip failed builds and builds they block. Coana and CLI errors still stop the run.',
  },
  dynamicSbomInferenceEcosystems: {
    type: 'string',
    isMultiple: true,
    description: `With --dynamic-sbom-inference, build facts only for these ecosystems. Repeat or use commas. Others keep their manifests. Default: all (${joinAnd(FACTS_PURL_TYPES.map(t => `${t} (${joinAnd(buildToolLabelsFor([t]))})`))}).`,
  },
  dynamicSbomInferenceIgnoreUnresolved: {
    type: 'boolean',
    description:
      'With --dynamic-sbom-inference, warn and omit unresolved dependencies. Overrides socket.json. Builds that fail to load still stop the scan.',
  },
  dynamicSbomInferenceSkipTooling: skipToolingFlag({
    overridesSocketJson: true,
    scope: 'With --dynamic-sbom-inference',
  }),
}

export type DynamicSbomInference = {
  // Unset for none.
  buildTimeout: BuildTimeout | undefined
  // Goes on past a build root whose own build fails.
  continueOnResolutionErrors: boolean
  // Unset leaves these to each build's socket.json.
  ignoreUnresolved: boolean | undefined
  purlTypes: FactsOnlyTypes
  skipTooling: boolean | undefined
}

export function parseDynamicSbomInferenceFlags(flags: {
  [flag: string]: unknown
}): DynamicSbomInference | undefined {
  if (!flags['dynamicSbomInference']) {
    for (const key of Object.keys(dynamicSbomInferenceFlags)) {
      if (isGiven(flags[key])) {
        throw new InputError(
          `--${camelToKebab(key)} requires --dynamic-sbom-inference`,
        )
      }
    }
    return undefined
  }
  const selected = parseEcosystemChoices(
    cmdFlagValueToArray(flags['dynamicSbomInferenceEcosystems']),
    FACTS_PURL_TYPES,
  )
  return {
    buildTimeout: parseBuildTimeout(flags, DSI_BUILD_TIMEOUT_KEY),
    continueOnResolutionErrors:
      !!flags['dynamicSbomInferenceContinueOnResolutionErrors'],
    ignoreUnresolved: flags['dynamicSbomInferenceIgnoreUnresolved'] as
      | boolean
      | undefined,
    skipTooling: flags['dynamicSbomInferenceSkipTooling'] as
      | boolean
      | undefined,
    purlTypes: isFactsOnlyTypes(selected) ? selected : FACTS_PURL_TYPES,
  }
}

const REACH_SEVERITIES = [
  'info',
  'low',
  'moderate',
  'high',
  'critical',
] as const

export type ReachSeverity = (typeof REACH_SEVERITIES)[number]

export function parseReachMinSeverity(
  value: unknown,
): ReachSeverity | undefined {
  if (value === undefined) {
    return undefined
  }
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  const severity = REACH_SEVERITIES.find(level => level === normalized)
  if (!severity) {
    throw new InputError(
      `Invalid --reach-min-severity value "${value}". Use ${REACH_SEVERITIES.join(', ')}.`,
    )
  }
  return severity
}

export const reachFlag: MeowFlags = {
  reach: {
    type: 'boolean',
    default: false,
    description: 'Run full application reachability analysis',
  },
}

export const reachabilityFlags: MeowFlags = {
  reachVersion: {
    type: 'string',
    description: `Use this @coana-tech/cli version (default ${COANA_CLI_VERSION}).`,
  },
  reachAdvisories: {
    type: 'string',
    isMultiple: true,
    description:
      'Check GHSA or CVE IDs. Repeat or use commas. GitHub maps CVEs to GHSAs. Other IDs get unknown status. Default: all.',
  },
  reachAnalysisMemoryLimit: {
    type: 'string',
    default: '8192',
    description: 'Memory per run, e.g. 512MB or 8GB (default 8GB).',
  },
  reachAnalysisTimeout: {
    type: 'string',
    default: '',
    description:
      'Time per run, e.g. 90s, 10m or 1h (default 10m). Split scans can take longer.',
  },
  reachConcurrency: {
    type: 'number',
    default: 1,
    description:
      'Limit parallel runs. Allow --reach-analysis-memory-limit for each run.',
  },
  reachContinueOnAnalysisErrors: {
    type: 'boolean',
    default: false,
    description:
      'Use saved results on analysis errors instead of stopping. Includes early stops flagged by --reach-incomplete-analysis-as-error.',
  },
  reachContinueOnInstallErrors: {
    type: 'boolean',
    default: false,
    description:
      'Use saved results if package installation fails instead of stopping.',
  },
  reachContinueOnMissingLockFiles: {
    type: 'boolean',
    default: false,
    description:
      'Continue if Gradle or sbt lacks a lockfile, version catalog or SBOM.',
  },
  reachContinueOnNoSourceFiles: {
    type: 'boolean',
    default: false,
    description:
      'Continue if a workspace has no source files for its ecosystem.',
  },
  reachDisableExternalToolChecks: {
    type: 'boolean',
    default: false,
    description: 'Disable external tool checks during reachability analysis.',
  },
  reachDebug: {
    type: 'boolean',
    default: false,
    description: 'Show detailed reachability logs.',
  },
  reachDetailedAnalysisLogFile: {
    type: 'boolean',
    default: false,
    description: 'Write a detailed log in each workspace root.',
  },
  reachDisableAnalytics: {
    type: 'boolean',
    default: false,
    description: 'Turn off reachability analytics and caching.',
  },
  reachDisableAnalysisSplitting: {
    type: 'boolean',
    default: false,
    hidden: true,
    description:
      'Deprecated: Analysis splitting is now disabled by default. This flag is a no-op.',
  },
  reachDisableDependencyDownloads: {
    type: 'boolean',
    default: false,
    description:
      'Use installed dependencies only. Missing packages count as install failures.',
  },
  reachEnableAnalysisSplitting: {
    type: 'boolean',
    default: false,
    hidden: true,
    description:
      'Deprecated: Analysis splitting is no longer supported. This flag is a no-op.',
  },
  reachEcosystems: {
    type: 'string',
    isMultiple: true,
    description: `Check these ecosystems. Repeat or use commas. Default: all (${getReachabilityEcosystemChoices().join(', ')}).`,
  },
  reachExcludePaths: {
    type: 'string',
    isMultiple: true,
    hidden: true,
    description: 'Deprecated. Use --exclude-paths. Repeat or use commas.',
  },
  reachFallbackToRegularScan: {
    type: 'boolean',
    default: false,
    description:
      'Run a regular scan if reachability fails. By default, the scan stops.',
  },
  reachIncompleteAnalysisAsError: {
    type: 'boolean',
    default: false,
    description:
      'Treat unreachable results from a partial run as errors. Use --reach-continue-on-analysis-errors to keep going.',
  },
  reachLazyMode: {
    type: 'boolean',
    default: false,
    hidden: true,
    description:
      'Deprecated: lazy mode is no longer supported. This flag is a no-op.',
  },
  reachMinSeverity: {
    type: 'string',
    description: `Minimum severity: ${REACH_SEVERITIES.join(', ')}. Default: all. Unrated issues always qualify.`,
  },
  reachRetainFactsFile: {
    type: 'boolean',
    default: false,
    description:
      'Keep .socket.facts.json after success. Delete it after review. Scans without --reach can upload stale results.',
  },
  reachSkipCache: {
    type: 'boolean',
    default: false,
    description: 'Skip cached settings from past runs.',
  },
  reachUseNpmCdxVersions: {
    type: 'boolean',
    default: false,
    description:
      'npm only. One CycloneDX file sets versions for one package.json. Add --reach-use-only-pregenerated-sboms.',
  },
  reachUseOnlyPregeneratedSboms: {
    type: 'boolean',
    default: false,
    description:
      'Use packages from supplied SBOMs. By default, the CLI also uploads manifests to locate projects.',
  },
}

export const excludePathsFlag: MeowFlags = {
  excludePaths: {
    type: 'string',
    isMultiple: true,
    description:
      'Skip matches in manifest and reach scans. Globs start at --cwd, not the reach target. Use tests at the root or **/tests at any depth. Repeat or use commas. No ! patterns. Other projects may still use excluded JVM or .NET code.',
  },
}

// Accepted for backwards compatibility but forwarded nowhere, so passing one
// must not imply --reach.
const DEPRECATED_NO_OP_REACH_FLAGS = new Set([
  'reachDisableAnalysisSplitting',
  'reachEnableAnalysisSplitting',
  'reachLazyMode',
])

// Check against the flag defaults. A zero timeout is the default, and
// 8GB, 8192MB and 8192 all set the same memory limit.
export function hasReachModifiers(flags: Record<string, unknown>): boolean {
  const names = Object.keys(reachabilityFlags)
  for (let i = 0, { length } = names; i < length; i += 1) {
    const name = names[i]!
    const value = flags[name]
    const flag = reachabilityFlags[name]!
    if (value === undefined || DEPRECATED_NO_OP_REACH_FLAGS.has(name)) {
      continue
    }
    if (name === 'reachAnalysisMemoryLimit') {
      const mb = reachMemoryLimitToMb(String(value))
      if (mb !== null && mb !== reachMemoryLimitToMb(String(flag.default))) {
        return true
      }
    } else if (name === 'reachAnalysisTimeout') {
      if (!isOmittedReachValue(String(value))) {
        return true
      }
    } else if (
      flag.isMultiple
        ? cmdFlagValueToArray(value).length
        : value !== flag.default
    ) {
      return true
    }
  }
  return false
}

export function parseExcludePaths(flags: Record<string, unknown>): string[] {
  const paths = cmdFlagValueToArray(flags['excludePaths'])
  assertValidExcludePaths(paths)
  return paths
}

// Keep advisory IDs local during dry runs. Resolve CVEs after validation.
export function parseReachFlags(
  flags: Record<string, unknown>,
  excludePaths: string[] = [],
): HandleCreateNewScanConfig['reach'] {
  const runReachabilityAnalysis = Boolean(flags['reach'])
  const reachMinSeverity = parseReachMinSeverity(flags['reachMinSeverity'])
  if (reachMinSeverity && !runReachabilityAnalysis) {
    throw new InputError('--reach-min-severity requires --reach')
  }
  const reachEcosystems = parseReachEcosystems(
    cmdFlagValueToArray(flags['reachEcosystems']),
  )
  const reachUseOnlyPregeneratedSboms = Boolean(
    flags['reachUseOnlyPregeneratedSboms'],
  )
  const reachUseNpmCdxVersions = Boolean(flags['reachUseNpmCdxVersions'])
  if (reachUseNpmCdxVersions) {
    if (!reachUseOnlyPregeneratedSboms) {
      throw new InputError(
        '--reach-use-npm-cdx-versions requires --reach-use-only-pregenerated-sboms',
      )
    }
    if (reachEcosystems.some(ecosystem => ecosystem !== NPM)) {
      throw new InputError(
        '--reach-use-npm-cdx-versions only supports npm. Omit --reach-ecosystems or set it to npm.',
      )
    }
    for (const name of ['dynamicSbomInference', 'bazel', 'uvMembers']) {
      if (flags[name]) {
        throw new InputError(
          `--reach-use-npm-cdx-versions cannot be combined with --${camelToKebab(name)}`,
        )
      }
    }
  }

  return {
    dynamicSbomInference: undefined,
    excludePaths,
    reachAdvisories: cmdFlagValueToArray(flags['reachAdvisories']),
    reachAnalysisMemoryLimit: String(flags['reachAnalysisMemoryLimit'] ?? ''),
    reachAnalysisTimeout: String(flags['reachAnalysisTimeout'] ?? ''),
    reachConcurrency: Number(
      flags['reachConcurrency'] ??
        reachabilityFlags['reachConcurrency']!.default,
    ),
    reachContinueOnAnalysisErrors: Boolean(
      flags['reachContinueOnAnalysisErrors'],
    ),
    reachContinueOnInstallErrors: Boolean(
      flags['reachContinueOnInstallErrors'],
    ),
    reachContinueOnMissingLockFiles: Boolean(
      flags['reachContinueOnMissingLockFiles'],
    ),
    reachContinueOnNoSourceFiles: Boolean(
      flags['reachContinueOnNoSourceFiles'],
    ),
    reachDebug: Boolean(flags['reachDebug']),
    reachDetailedAnalysisLogFile: Boolean(
      flags['reachDetailedAnalysisLogFile'],
    ),
    reachDisableAnalytics: Boolean(flags['reachDisableAnalytics']),
    reachDisableDependencyDownloads: Boolean(
      flags['reachDisableDependencyDownloads'],
    ),
    reachDisableExternalToolChecks: Boolean(
      flags['reachDisableExternalToolChecks'],
    ),
    reachEcosystems: reachUseNpmCdxVersions ? [NPM] : reachEcosystems,
    reachExcludePaths: cmdFlagValueToArray(flags['reachExcludePaths']),
    reachFallbackToRegularScan: Boolean(flags['reachFallbackToRegularScan']),
    reachIncompleteAnalysisAsError: Boolean(
      flags['reachIncompleteAnalysisAsError'],
    ),
    reachMinSeverity,
    reachRetainFactsFile: Boolean(flags['reachRetainFactsFile']),
    reachSkipCache: Boolean(flags['reachSkipCache']),
    reachUseNpmCdxVersions,
    reachUseOnlyPregeneratedSboms,
    reachVersion: flags['reachVersion'] as string | undefined,
    runReachabilityAnalysis,
  }
}

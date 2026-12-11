import { COANA_CLI_VERSION } from '../../constants.mts'
import { joinAnd } from '../../utils/arrays.mts'
import { cmdFlagValueToArray } from '../../utils/cmd.mts'
import { isFactsOnlyTypes } from '../../utils/coana.mts'
import {
  getReachabilityEcosystemChoices,
  parseEcosystemChoices,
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

import type { MeowFlags } from '../../flags.mts'
import type { FactsOnlyTypes } from '../../utils/coana.mts'
import type { BuildTimeout } from '../manifest/run-manifest-facts.mts'

// Shared prefix so each command can append what the SBOMs are used for, which
// differs: reachability is optional on `scan create` and always on for
// `scan reach`.
export const DYNAMIC_SBOM_INFERENCE_DESCRIPTION =
  'For Gradle, sbt, Maven and .NET: generate a Socket facts SBOM (produced directly by each package manager) per independent build root, instead of one synthetic root.'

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
  const description = `set the timeout for each build root's build tool runs, taken together, as ${TIMEOUT_FORMAT}. A root that runs past it fails, and 0 means no timeout. Defaults to ${DEFAULT_BUILD_TIMEOUT_SECONDS}, or ${DEFAULT_COMPILE_BUILD_TIMEOUT_SECONDS} on a reachability scan of a root whose socket.json sets reachability.build to "compile".`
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
      'With --dynamic-sbom-inference: leave out a build root whose own build fails, and the build roots it holds back, instead of aborting; they get no Socket facts. Other build roots, including builds of their own beneath it, are still built. A failure of Coana or the CLI still aborts.',
  },
  dynamicSbomInferenceEcosystems: {
    type: 'string',
    isMultiple: true,
    description: `With --dynamic-sbom-inference: generate Socket facts only for these ecosystems, as either a comma separated value or as multiple flags; the others keep their manifest files as they are. Supported: ${joinAnd(FACTS_PURL_TYPES.map(t => `${t} (${joinAnd(buildToolLabelsFor([t]))})`))}. Defaults to all of them.`,
  },
  dynamicSbomInferenceIgnoreUnresolved: {
    type: 'boolean',
    description:
      "With --dynamic-sbom-inference: warn on unresolved dependencies instead of failing the build (unresolved deps are not emitted to the facts files); overrides each build's socket.json setting. A build that cannot be loaded, for example over a missing imported Maven BOM, still fails.",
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

export const reachabilityFlags: MeowFlags = {
  reachVersion: {
    type: 'string',
    description: `Override the version of @coana-tech/cli used for reachability analysis. Default: ${COANA_CLI_VERSION}.`,
  },
  reachAdvisories: {
    type: 'string',
    isMultiple: true,
    description:
      'List of advisories to run reachability analysis for, as GHSA or CVE IDs, either as a comma separated value or as multiple flags. CVE IDs are converted to GHSA IDs through the GitHub API. Vulnerabilities from other advisories get unknown reachability. Defaults to all advisories.',
  },
  reachAnalysisMemoryLimit: {
    type: 'string',
    default: '8192',
    description:
      'The maximum memory for the reachability analysis as a whole number optionally followed by MB or GB (e.g. 512MB, 8GB). The default is 8GB.',
  },
  reachAnalysisTimeout: {
    type: 'string',
    default: '',
    description:
      'Set the timeout for the reachability analysis as a whole number optionally followed by s, m or h (e.g. 90s, 10m, 1h). Defaults to 10m. Split analysis runs may cause the total scan time to exceed this timeout significantly.',
  },
  reachConcurrency: {
    type: 'number',
    default: 1,
    description:
      'Set the maximum number of concurrent reachability analysis runs. It is recommended to choose a concurrency level that ensures each analysis run has at least the --reach-analysis-memory-limit amount of memory available.',
  },
  reachContinueOnAnalysisErrors: {
    type: 'boolean',
    default: false,
    description:
      'Continue reachability analysis when errors occur (timeouts, OOM, parse errors, etc.), falling back to precomputed reachability results. By default, the CLI halts on analysis errors. With --reach-incomplete-analysis-as-error, an unreachable verdict from an analysis that stopped early is an error too.',
  },
  reachContinueOnInstallErrors: {
    type: 'boolean',
    default: false,
    description:
      'Continue reachability analysis when package installation fails, falling back to precomputed reachability results. By default, the CLI halts on installation errors.',
  },
  reachContinueOnMissingLockFiles: {
    type: 'boolean',
    default: false,
    description:
      'Continue reachability analysis when a Gradle or SBT project is missing its lock file (or version catalog / pre-generated SBOM). By default, the CLI halts.',
  },
  reachContinueOnNoSourceFiles: {
    type: 'boolean',
    default: false,
    description:
      'Continue reachability analysis when a workspace contains no source files for its ecosystem. By default, the CLI halts.',
  },
  reachDisableExternalToolChecks: {
    type: 'boolean',
    default: false,
    description: 'Disable external tool checks during reachability analysis.',
  },
  reachDebug: {
    type: 'boolean',
    default: false,
    description:
      'Enable debug mode for reachability analysis. Provides verbose logging from the reachability CLI.',
  },
  reachDetailedAnalysisLogFile: {
    type: 'boolean',
    default: false,
    description:
      'A log file with detailed analysis logs is written to root of each analyzed workspace.',
  },
  reachDisableAnalytics: {
    type: 'boolean',
    default: false,
    description:
      'Disable reachability analytics sharing with Socket. Also disables caching-based optimizations.',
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
      "Only analyze dependencies that are already installed (e.g. in the project's .venv, vendor directory or module cache). Missing dependencies count as installation failures.",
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
    description: `List of ecosystems to conduct reachability analysis on, as either a comma separated value or as multiple flags. Supported: ${getReachabilityEcosystemChoices().join(', ')}. Defaults to all supported ecosystems.`,
  },
  reachExcludePaths: {
    type: 'string',
    isMultiple: true,
    hidden: true,
    description:
      'Deprecated: use --exclude-paths instead. List of paths to exclude from reachability analysis, as either a comma separated value or as multiple flags.',
  },
  reachFallbackToRegularScan: {
    type: 'boolean',
    default: false,
    description:
      'If reachability analysis fails, continue with a regular SCA scan (without reachability results) instead of halting. By default, the CLI halts on reachability errors.',
  },
  reachIncompleteAnalysisAsError: {
    type: 'boolean',
    default: false,
    description:
      'An analysis that stops early (e.g. at --reach-analysis-timeout or --reach-analysis-memory-limit) can report a vulnerability unreachable because it found no path before it stopped. Report such a vulnerability as an analysis error instead. Analysis errors halt the scan unless --reach-continue-on-analysis-errors is set.',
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
    description: `Check reachability for vulnerabilities at or above this level: ${REACH_SEVERITIES.join(', ')}. Defaults to all levels. Vulnerabilities with no severity still qualify.`,
  },
  reachRetainFactsFile: {
    type: 'boolean',
    default: false,
    description:
      'Keep the `.socket.facts.json` reachability report that the analysis writes to the scan directory instead of deleting it after a successful scan. Delete it once inspected: later reachability scans ignore it, but a scan without --reach uploads it as an SBOM carrying stale reachability results.',
  },
  reachSkipCache: {
    type: 'boolean',
    default: false,
    description:
      'Skip caching-based optimizations. By default, the reachability analysis will use cached configurations from previous runs to speed up the analysis.',
  },
  reachUseOnlyPregeneratedSboms: {
    type: 'boolean',
    default: false,
    description:
      'When using this option, the scan is created based only on pre-generated CDX and SPDX files in your project.',
  },
}

export const excludePathsFlag: MeowFlags = {
  excludePaths: {
    type: 'string',
    isMultiple: true,
    description:
      'List of glob patterns to exclude from the scan, including SCA/SBOM manifest discovery and (when --reach is enabled) full application reachability analysis. Patterns are anchored micromatch globs matched relative to the Socket scan root, which is the command working directory (`--cwd` if set), not the reachability target: `tests` matches only `<cwd>/tests`; use `**/tests` to match at any depth. Negation patterns (`!path`) are not supported. Accepts a comma-separated value or multiple flags. An excluded JVM build module or .NET project is not analysed as a project of its own, but where a project that is not excluded depends on it, its code is analysed as part of that project. A build module or project outside the scan root cannot be excluded.',
  },
}

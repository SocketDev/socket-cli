import type { BuildTimeout } from '../src/commands/manifest/run-manifest-facts.mts'
import type { ReachabilityOptions } from '../src/commands/scan/perform-reachability-analysis.mts'
import type { DynamicSbomInference } from '../src/commands/scan/reachability-flags.mts'

// A build timeout set on the command line.
export const BUILD_TIMEOUT: BuildTimeout = {
  flag: '--dynamic-sbom-inference-build-timeout',
  seconds: 300,
  source: 'flag',
}

// --dynamic-sbom-inference for every ecosystem, with only what a test sets.
export function makeDynamicSbomInference(
  overrides: Partial<DynamicSbomInference> = {},
): DynamicSbomInference {
  return {
    buildTimeout: undefined,
    continueOnResolutionErrors: false,
    ignoreUnresolved: undefined,
    skipTooling: undefined,
    purlTypes: ['maven', 'nuget'],
    ...overrides,
  }
}

// Mirrors the CLI flag defaults, so a test spreads this and sets only what it
// exercises.
export function makeReachabilityOptions(): ReachabilityOptions {
  return {
    dynamicSbomInference: undefined,
    excludePaths: [],
    reachAdvisories: [],
    reachAnalysisMemoryLimit: '8192',
    reachAnalysisTimeout: '',
    reachConcurrency: 1,
    reachContinueOnAnalysisErrors: false,
    reachContinueOnInstallErrors: false,
    reachContinueOnMissingLockFiles: false,
    reachContinueOnNoSourceFiles: false,
    reachDebug: false,
    reachDetailedAnalysisLogFile: false,
    reachDisableAnalytics: false,
    reachDisableDependencyDownloads: false,
    reachDisableExternalToolChecks: false,
    reachEcosystems: [],
    reachExcludePaths: [],
    reachIncompleteAnalysisAsError: false,
    reachRetainFactsFile: false,
    reachSkipCache: false,
    reachUseNpmCdxVersions: false,
    reachUseOnlyPregeneratedSboms: false,
    reachVersion: undefined,
  }
}

import path from 'node:path'

import {
  buildsSetting,
  createBuildRootSettingsResolver,
  describeDisabledBy,
  displayPath,
  rejectIncludeToolingOptOut,
  socketJsonPath,
} from './build-root-config.mts'
import {
  addMembership,
  emptyMembership,
  findBuildToolCandidates,
  hasRootMarker,
  isBuildCovered,
  isBuildRootCovered,
  isPathInside,
  isRootCovered,
  membershipOf,
  unionMemberships,
  withoutDisabledFlags,
} from './discover-manifest-roots.mts'
import { loadBuild, withModules } from './load-build.mts'
import { parseBuildToolOpts } from './parse-build-tool-opts.mts'
import {
  DSI_SETUP_COMMAND,
  createSocketFactsWorkDir,
  generateManifestFacts,
  keepFacts,
  readsReachabilitySettings,
  rootBuildTime,
  runManifestFacts,
} from './run-manifest-facts.mts'
import {
  BUILD_FILES,
  buildRootPath,
  resolveBuildToolBin,
  socketFactsPath,
} from './scripts/build-tool.mts'
import { loadSocketConfig } from '../../utils/config.mts'
import { envAsBoolean } from '../../utils/env.mts'
import { realpathOrResolved, withTmpDir } from '../../utils/fs.mts'
import { getOrInsert } from '../../utils/get-or-insert.mts'
import { logger } from '../../utils/logger.mts'
import { readOrDefaultSocketJson } from '../../utils/socket-json.mts'

import type { ResolvedBuildRootSettings } from './build-root-config.mts'
import type { BuildRoot, Membership } from './discover-manifest-roots.mts'
import type { LoadedBuild } from './load-build.mts'
import type {
  BuildOptionHints,
  BuildTimeout,
  CommandHints,
  FailedBuildProject,
  ResolutionFailure,
  RunManifestFactsOutcome,
  RunManifestFactsResult,
  SocketFactsContext,
  SocketFactsRunOptions,
  SocketFactsWorkDir,
} from './run-manifest-facts.mts'
import type { BuildTool } from './scripts/build-tool.mts'
import type { PURL_Type } from '../../utils/ecosystem.mts'
import type {
  ReachabilitySettings,
  SocketJson,
} from '../../utils/socket-json.mts'

function normalizePathKey(value: string): string {
  return value.replaceAll('\\', '/')
}

export type RecursiveManifestOutcomeStatus =
  | 'aborted'
  | 'empty'
  | 'failed'
  | 'generated'
  | 'skippedCovered'
  | 'skippedDisabled'

export type RecursiveManifestOutcome = BuildRoot & {
  // Of an aborted root: the failed build roots that held it back.
  abortedBy?: string[] | undefined
  // Of a failed root: who is blamed for the failure.
  blame?: ResolutionFailure['blame'] | undefined
  // The facts file of a dropped run, or of a failed or held back root, which no
  // kept run wrote: it holds no kept build's facts, so it must not be collected.
  discardedFactsPath?: string | undefined
  ecosystem: BuildTool
  factsPath?: string | undefined
  // Of a failed root: why, and whether the run went on without it.
  reason?: string | undefined
  skipped?: boolean | undefined
  status: RecursiveManifestOutcomeStatus
}

export type EcosystemBuildConfig = {
  bin: string
  buildOpts: string[]
  excludeConfigs: string
  ignoreUnresolved: boolean
  includeConfigs: string
  javaHome: string | undefined
  // Set only by the dynamic SBOM inference walk, on a reachability scan.
  reachability?: ReachabilitySettings | undefined
  // Set when this build root should be skipped entirely (never invoked).
  skipReason: string | undefined
  skipTooling: boolean
  verbose: boolean
}

// A cascaded (not just root-level) disabled additionally skips this one build
// root here, on top of its existing root-only ecosystem-wide meaning for
// auto/gradle/etc. facts:false has no pom-mode equivalent here (facts-only),
// so it skips too.
function getSkipReason(
  ecosystem: BuildTool,
  section:
    | { disabled?: boolean | undefined; facts?: boolean | undefined }
    | undefined,
): string | undefined {
  if (section?.disabled) {
    return `defaults.manifest.${ecosystem}.disabled is true`
  }
  if (
    (ecosystem === 'gradle' || ecosystem === 'sbt') &&
    section?.facts === false
  ) {
    return `defaults.manifest.${ecosystem}.facts is false (pom mode)`
  }
  return undefined
}

// What a build reads: its settings on a reachability scan, unless skipped.
function reachabilityOf(
  context: SocketFactsContext,
  tool: BuildTool,
  settings: ResolvedBuildRootSettings,
): ReachabilitySettings | undefined {
  return readsReachabilitySettings(context) &&
    !getSkipReason(tool, settings.sockJson.defaults?.manifest?.[tool])
    ? settings.reachability()
    : undefined
}

type Candidate = {
  index: number
  // A build of its own (see hasRootMarker): covered only by the builds that
  // load everything it loads, which only running it tells.
  marker: boolean
  root: BuildRoot
}

type Run = Candidate & {
  membership: Membership
  // Undefined when the build had nothing to resolve.
  result: RunManifestFactsResult | undefined
}

// A build skipped by its own `builds` entry, loaded to skip what it loads.
type Load = Candidate & LoadedBuild

// What a failed build holds back of the builds not yet run. `members`: the
// builds its tool read, and those in or under a project whose modules it
// could not read, but builds of their own. `directory`: everything in or
// under its directory, when the run does not go on past it or nothing tells
// what its tool read; going on past it, builds of their own still run.
type HeldBack =
  | { by: 'directory' }
  | { by: 'members'; membership: Membership; unknownDirs: string[] }

// `skipped`: the run goes on past it.
type Failed = { failure: ResolutionFailure; held: HeldBack; skipped: boolean }

type WalkContext = {
  buildTimeout: BuildTimeout | undefined
  // Every run writes into the work dir, so a dropped run leaves the facts
  // file at its target as it was.
  context: SocketFactsContext & { workDir: SocketFactsWorkDir }
  excludePaths: string[] | undefined
  hints: CommandHints
  ignoreUnresolved: boolean | undefined
  realCwd: string
  resolveSettings: (
    tool: BuildTool,
    root: BuildRoot,
  ) => ResolvedBuildRootSettings
  skipTooling: boolean | undefined
  verbose: boolean
}

type Loader = { path: string; skipped: boolean }

// What loads a build another build covers, for messages.
function describeLoader(loader: Loader | undefined): string {
  return loader?.skipped
    ? `it is part of ${loader.path}, which is skipped`
    : `${loader?.path ?? 'another build'} builds it`
}

function statusOf(loader: Loader | undefined): RecursiveManifestOutcomeStatus {
  return loader?.skipped ? 'skippedDisabled' : 'skippedCovered'
}

// A failure's remedy is the build root's socket.json, which the dynamic SBOM
// inference wizard writes.
export function dsiHints(hints: CommandHints, dir: string): BuildOptionHints {
  return {
    ...hints,
    setupCommand: DSI_SETUP_COMMAND,
    socketJson: socketJsonPath(dir),
  }
}

export function socketFactsRunOptions(
  ecosystem: BuildTool,
  root: BuildRoot,
  config: EcosystemBuildConfig,
  {
    context,
    excludeBase,
    excludePaths,
    hints,
  }: {
    context?: SocketFactsContext | undefined
    excludeBase: string | undefined
    excludePaths: string[] | undefined
    hints?: BuildOptionHints | undefined
  },
): SocketFactsRunOptions {
  return {
    bin: config.bin,
    buildOpts: config.buildOpts,
    context,
    cwd: root.dir,
    ecosystem,
    entryFile: root.entryFile,
    excludeBase,
    excludeConfigs: config.excludeConfigs,
    excludePaths,
    hints,
    ignoreUnresolved: config.ignoreUnresolved,
    includeConfigs: config.includeConfigs,
    javaHome: config.javaHome,
    reachability: config.reachability,
    skipTooling: config.skipTooling,
    verbose: config.verbose,
  }
}

async function everyAsync<T>(
  items: readonly T[],
  test: (item: T) => Promise<boolean>,
): Promise<boolean> {
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    if (!(await test(item))) {
      return false
    }
  }
  return true
}

// Order-independent: a run that a later build turns out to load is dropped.
async function walkTool(
  ctx: WalkContext,
  ecosystem: BuildTool,
  roots: readonly BuildRoot[],
): Promise<RecursiveManifestOutcome[]> {
  const buildFiles = BUILD_FILES[ecosystem]
  const candidates: Candidate[] = roots.map((root, index) => ({
    index,
    marker: hasRootMarker(ecosystem, root),
    root,
  }))
  // The tool run in a directory without a root marker loads the build of the
  // nearest ancestor that has one, so that build's skip applies to it.
  const ancestorBuild = candidates.map(candidate => {
    if (
      buildFiles.byFile ||
      !buildFiles.loadsAncestorBuild ||
      buildFiles.loadsAncestorBuild.except.includes(
        path.basename(candidate.root.dir),
      ) ||
      candidate.marker
    ) {
      return undefined
    }
    let nearest: Candidate | undefined
    for (const other of candidates) {
      if (
        other.marker &&
        other.root.dir !== candidate.root.dir &&
        isPathInside(other.root.dir, candidate.root.dir) &&
        (!nearest || other.root.dir.length > nearest.root.dir.length)
      ) {
        nearest = other
      }
    }
    return nearest
  })

  const resolvedFor = ({ root }: Candidate) =>
    ctx.resolveSettings(ecosystem, root)
  const configs = new Map<string, EcosystemBuildConfig>()
  const configFor = (candidate: Candidate): EcosystemBuildConfig => {
    const resolved = resolvedFor(candidate)
    const { dir } = candidate.root
    // Builds sharing a directory and its settings resolve them once.
    return getOrInsert(configs, `${dir}\0${resolved.entryKey ?? ''}`, () => ({
      ...resolveEcosystemConfig(ecosystem, dir, resolved.sockJson),
      reachability: reachabilityOf(ctx.context, ecosystem, resolved),
    }))
  }

  // 'load' when the build's own entry skips it, 'skip' when a directory
  // setting or the build it belongs to does.
  const skips = new Map<number, 'load' | 'skip' | undefined>()
  const warnedSkips = new Set<string>()
  const warnOnce = (message: string) => {
    if (!warnedSkips.has(message)) {
      warnedSkips.add(message)
      logger.warn(message)
    }
  }
  const skipOf = (candidate: Candidate): 'load' | 'skip' | undefined =>
    getOrInsert(skips, candidate.index, () => {
      const { disabledBy } = resolvedFor(candidate)
      const { skipReason } = configFor(candidate)
      const ancestor = ancestorBuild[candidate.index]
      if (disabledBy?.key) {
        return 'load'
      }
      if (skipReason) {
        // One line per setting, not per build root it skips.
        warnOnce(
          disabledBy
            ? `Skipping ${ecosystem} builds in and beneath ${displayPath(disabledBy.dir)}: ${describeDisabledBy(ecosystem, disabledBy)}.`
            : `Skipping ${buildRootPath(candidate.root)} (${ecosystem}): ${skipReason}.`,
        )
        return 'skip'
      }
      return ancestor && skipOf(ancestor) ? 'skip' : undefined
    })

  const options = new Map<number, SocketFactsRunOptions>()
  const optionsFor = (candidate: Candidate): SocketFactsRunOptions =>
    getOrInsert(options, candidate.index, () =>
      runOptions(ctx, ecosystem, candidate, configFor(candidate)),
    )

  // A solution the SDK cannot read, built through its twin instead.
  const superseded = new Map<number, Promise<boolean>>()
  const isSuperseded = (candidate: Candidate): Promise<boolean> =>
    getOrInsert(superseded, candidate.index, async () =>
      ecosystem === 'dotnet'
        ? await isRootCovered(
            emptyMembership(),
            ecosystem,
            candidate.root,
            optionsFor(candidate),
          )
        : false,
    )

  const isCovered = (covered: Membership, candidate: Candidate) =>
    isBuildCovered(covered, ecosystem, candidate.root, optionsFor(candidate))
  const isRunCovered = (covered: Membership, run: Run) =>
    isBuildCovered(
      covered,
      ecosystem,
      run.root,
      optionsFor(run),
      run.membership,
    )
  // Whether a build loads `candidate`'s project, even one that is a build of
  // its own: what excuses its failure.
  const isLoadedBy = (covered: Membership, candidate: Candidate) =>
    isRootCovered(covered, ecosystem, candidate.root, optionsFor(candidate))
  const isCheaplyCovered = (covered: Membership, candidate: Candidate) =>
    !candidate.marker && isBuildRootCovered(covered, ecosystem, candidate.root)

  const runs = new Map<number, Run>()
  const loads = new Map<number, Load>()
  const failures: Candidate[] = []
  const failed = new Map<number, Failed>()
  const fail = async (candidate: Candidate, failure: ResolutionFailure) => {
    failures.push(candidate)
    const skipped =
      !!ctx.context.continueOnResolutionErrors && isContinuable(failure)
    failed.set(candidate.index, {
      failure,
      held:
        skipped && failure.projects !== 'unreported'
          ? await heldMembers(failure.projects, ctx.realCwd)
          : { by: 'directory' },
      skipped,
    })
  }

  // Drops, latest first, each run the others or the skipped builds cover
  // while every run dropped before stays covered.
  const keptRuns = async (free: Set<Run>): Promise<Run[]> => {
    const ordered = [...free].sort((a, b) => a.index - b.index)
    const kept = new Set(ordered)
    const dropped: Run[] = []
    const skipped = [...loads.values()].map(load => load.membership)
    // How many kept runs and skipped builds load each path: only a run whose
    // own paths another loads too can be covered, so most skip the union.
    const loaders = new Map<string, number>()
    const count = (membership: Membership, by: 1 | -1) => {
      for (const key of [...membership.dirs, ...membership.files]) {
        const normalized = normalizePathKey(key)
        loaders.set(normalized, (loaders.get(normalized) ?? 0) + by)
      }
    }
    const loadedByOthers = (run: Run, key: string) =>
      (loaders.get(normalizePathKey(key)) ?? 0) -
        ([...run.membership.dirs, ...run.membership.files].some(
          candidate => normalizePathKey(candidate) === normalizePathKey(key),
        )
          ? 1
          : 0) >
      0
    // Covering a run takes another loading its root or something it loads.
    const mayBeCovered = (run: Run): boolean =>
      [
        buildRootPath(run.root),
        ...(buildFiles.byFile
          ? []
          : buildFiles.names.map(name => path.join(run.root.dir, name))),
        run.root.dir,
        ...run.membership.dirs,
        ...run.membership.files,
      ].some(key => loadedByOthers(run, key))
    for (const membership of [...skipped, ...ordered.map(r => r.membership)]) {
      count(membership, 1)
    }
    const latestFirst = [...ordered].sort((a, b) => b.index - a.index)
    for (const run of latestFirst) {
      if (!mayBeCovered(run)) {
        continue
      }
      const others = unionMemberships([
        ...skipped,
        ...[...kept]
          .filter(other => other !== run)
          .map(other => other.membership),
      ])
      if (
        // eslint-disable-next-line no-await-in-loop
        (await isRunCovered(others, run)) &&
        // eslint-disable-next-line no-await-in-loop
        (await everyAsync(dropped, done => isRunCovered(others, done)))
      ) {
        kept.delete(run)
        dropped.push(run)
        count(run.membership, -1)
      }
    }
    return ordered.filter(run => kept.has(run))
  }

  let free = new Set<Run>()
  let kept: Run[] = []
  let coverage = emptyMembership()
  let skippedCoverage = emptyMembership()
  let uncoveredFailures: Candidate[] = []
  // Set when a run or load is added: only then can coverage change.
  let unsettled = false
  const settle = async () => {
    for (;;) {
      if (unsettled) {
        unsettled = false
        free = new Set([...runs.values()].filter(run => !heldBackBy(run)))
        // eslint-disable-next-line no-await-in-loop
        kept = await keptRuns(free)
        coverage = unionMemberships(kept.map(run => run.membership))
        skippedCoverage = unionMemberships(
          [...loads.values()].map(load => load.membership),
        )
      }
      const stillFailed: Candidate[] = []
      for (const failure of failures) {
        if (
          // eslint-disable-next-line no-await-in-loop
          !(await isLoadedBy(coverage, failure)) &&
          // eslint-disable-next-line no-await-in-loop
          !(await isLoadedBy(skippedCoverage, failure))
        ) {
          stillFailed.push(failure)
        }
      }
      uncoveredFailures = stillFailed
      // A failure the walk goes on past holds back its modules' runs from
      // before it too, as if they had come after it, until a build loads it.
      if ([...runs.values()].every(run => free.has(run) !== heldBackBy(run))) {
        return
      }
      unsettled = true
    }
  }
  // Going on past a failed build, a build of its own still runs: only running
  // it tells whether the failed build would have loaded all it loads. A build
  // loading the build of its ancestor loads that build.
  const holds = (failure: Candidate, candidate: Candidate): boolean => {
    const { held, skipped } = failed.get(failure.index)!
    if (held.by === 'directory') {
      return (
        !(skipped && candidate.marker) &&
        isPathInside(failure.root.dir, candidate.root.dir)
      )
    }
    return (
      !candidate.marker &&
      (isBuildRootCovered(held.membership, ecosystem, candidate.root) ||
        held.unknownDirs.some(dir => isPathInside(dir, candidate.root.dir)) ||
        ancestorBuild[candidate.index] === failure)
    )
  }
  // A run that finished before a failure stays kept unless the walk goes on
  // past that failure, which must not let the run stand in for its modules.
  const holdersOf = (candidate: Candidate): Candidate[] =>
    uncoveredFailures.filter(
      failure =>
        failure !== candidate &&
        (!runs.has(candidate.index) || failed.get(failure.index)!.skipped) &&
        holds(failure, candidate),
    )
  const heldBackBy = (candidate: Candidate): boolean =>
    !!holdersOf(candidate).length

  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    await settle()
    let next: Candidate | undefined
    for (const candidate of candidates) {
      const { index } = candidate
      if (
        runs.has(index) ||
        loads.has(index) ||
        failures.includes(candidate) ||
        heldBackBy(candidate) ||
        isCheaplyCovered(coverage, candidate) ||
        isCheaplyCovered(skippedCoverage, candidate) ||
        skipOf(candidate) === 'skip' ||
        // eslint-disable-next-line no-await-in-loop
        (await isSuperseded(candidate)) ||
        // eslint-disable-next-line no-await-in-loop
        (await isCovered(coverage, candidate)) ||
        // eslint-disable-next-line no-await-in-loop
        (await isCovered(skippedCoverage, candidate))
      ) {
        continue
      }
      next = candidate
      break
    }
    if (!next) {
      break
    }
    if (skipOf(next) === 'load') {
      // eslint-disable-next-line no-await-in-loop
      const loaded = await loadBuild(optionsFor(next))
      const why = describeDisabledBy(ecosystem, resolvedFor(next).disabledBy!)
      if ('failure' in loaded) {
        const reason = `Could not load ${buildRootPath(next.root)} to tell which builds to skip with it (${why}). Fix its settings, or skip its whole directory instead, with \`${DSI_SETUP_COMMAND}\`.`
        logger.fail(reason)
        // eslint-disable-next-line no-await-in-loop
        await fail(next, { ...loaded.failure, reason })
      } else {
        loads.set(next.index, { ...next, ...loaded })
        unsettled = true
      }
      continue
    }
    // Only a build that generates facts resolves tooling: one skipped, or
    // built by another, does not.
    if (ctx.skipTooling === undefined) {
      rejectIncludeToolingOptOut(
        resolvedFor(next).sockJson.defaults?.manifest?.[ecosystem],
        `The socket.json settings of ${buildRootPath(next.root)}`,
        DSI_SETUP_COMMAND,
      )
    }
    // eslint-disable-next-line no-await-in-loop
    const run = await runCandidate(ctx, next, optionsFor(next))
    if ('failure' in run) {
      // eslint-disable-next-line no-await-in-loop
      await fail(next, run.failure)
    } else {
      runs.set(next.index, run)
      unsettled = true
    }
  }

  // The first kept run, or else skipped build, that loads `candidate`.
  const loaderOf = async (
    candidate: Candidate,
  ): Promise<Loader | undefined> => {
    const ownRun = runs.get(candidate.index)
    const loaders: Array<{
      membership: Membership
      root: BuildRoot
      skipped: boolean
    }> = [
      ...kept
        .filter(run => run !== ownRun)
        .map(run => ({ ...run, skipped: false })),
      ...[...loads.values()].map(load => ({ ...load, skipped: true })),
    ]
    for (const loader of loaders) {
      if (
        // eslint-disable-next-line no-await-in-loop
        await (ownRun
          ? isRunCovered(loader.membership, ownRun)
          : isLoadedBy(loader.membership, candidate))
      ) {
        return { path: buildRootPath(loader.root), skipped: loader.skipped }
      }
    }
    return undefined
  }

  const keptSet = new Set(kept)
  const keptTargets = new Set(kept.map(run => run.result?.targetPath))
  // What an earlier scan left there.
  const staleFactsOf = (candidate: Candidate): string | undefined => {
    const target = socketFactsPath(ecosystem, candidate.root)
    return keptTargets.has(target) ? undefined : target
  }
  const outcomes: RecursiveManifestOutcome[] = []
  for (const candidate of candidates) {
    const { index, root } = candidate
    const run = runs.get(index)
    if (run && keptSet.has(run)) {
      if (run.result) {
        // eslint-disable-next-line no-await-in-loop
        await keepFacts(ctx.context.workDir, run.result)
      }
      outcomes.push({
        ...root,
        ecosystem,
        ...(run.result ? { factsPath: run.result.targetPath } : {}),
        status: run.result ? 'generated' : 'empty',
      })
      continue
    }
    let status: RecursiveManifestOutcomeStatus
    let discardedFactsPath: string | undefined
    if (run) {
      if (run.result && !keptTargets.has(run.result.targetPath)) {
        discardedFactsPath = run.result.targetPath
      }
      // eslint-disable-next-line no-await-in-loop
      const loader = await loaderOf(candidate)
      // A build another loads is covered, whichever failure holds it back.
      status = !loader && heldBackBy(candidate) ? 'aborted' : statusOf(loader)
      if (status !== 'aborted' && run.result) {
        logger.info(
          `Dropping the Socket facts of ${buildRootPath(root)}: ${describeLoader(loader)}.`,
        )
      }
    } else if (loads.has(index)) {
      // eslint-disable-next-line no-await-in-loop
      if (await isCovered(coverage, candidate)) {
        status = 'skippedCovered'
      } else {
        status = 'skippedDisabled'
        logger.warn(
          `Skipping ${withModules(buildRootPath(root), loads.get(index)!.modules)}: ${describeDisabledBy(ecosystem, resolvedFor(candidate).disabledBy!)}.`,
        )
      }
    } else if (failures.includes(candidate)) {
      if (uncoveredFailures.includes(candidate)) {
        status = 'failed'
        const { failure, skipped } = failed.get(index)!
        const discardedFactsPath = staleFactsOf(candidate)
        outcomes.push({
          ...root,
          blame: failure.blame,
          ...(discardedFactsPath ? { discardedFactsPath } : {}),
          ecosystem,
          reason: failure.reason,
          skipped,
          status,
        })
        continue
      } else {
        // eslint-disable-next-line no-await-in-loop
        const loader = await loaderOf(candidate)
        if (skipOf(candidate) !== 'load') {
          logger.info(
            `${buildRootPath(root)} failed to generate Socket facts on its own, but ${describeLoader(loader)}, so its failure is ignored.`,
          )
        }
        status = statusOf(loader)
        discardedFactsPath = staleFactsOf(candidate)
      }
      // eslint-disable-next-line no-await-in-loop
    } else if (await isCovered(coverage, candidate)) {
      status = 'skippedCovered'
      // eslint-disable-next-line no-await-in-loop
    } else if (await isCovered(skippedCoverage, candidate)) {
      status = 'skippedDisabled'
    } else if (heldBackBy(candidate)) {
      status = 'aborted'
    } else if (skipOf(candidate)) {
      status = 'skippedDisabled'
    } else {
      // A solution the SDK cannot read, built through its twin.
      status = 'skippedCovered'
    }
    if (status === 'aborted') {
      discardedFactsPath ??= staleFactsOf(candidate)
    }
    if (status === 'skippedCovered') {
      // eslint-disable-next-line no-await-in-loop
      await warnUnappliedEntry(candidate, resolvedFor(candidate).entryKey, () =>
        loaderOf(candidate),
      )
    }
    outcomes.push({
      ...root,
      ...(status === 'aborted'
        ? {
            abortedBy: holdersOf(candidate).map(failure =>
              buildRootPath(failure.root),
            ),
          }
        : {}),
      ...(discardedFactsPath ? { discardedFactsPath } : {}),
      ecosystem,
      status,
    })
  }

  for (const failure of uncoveredFailures) {
    const path = buildRootPath(failure.root)
    const aborted = outcomes.filter(o => o.abortedBy?.includes(path))
    const { held, skipped } = failed.get(failure.index)!
    const list = aborted.map(o => `\n  - ${buildRootPath(o)}`).join('')
    if (skipped) {
      const heldBack = !aborted.length
        ? '. '
        : held.by === 'members'
          ? `, and the ${aborted.length} build root(s) that are its modules or that its build tool could not tell apart from them:${list}\n`
          : `, and the ${aborted.length} build root(s) in or under ${displayPath(failure.root.dir)}, which cannot be told apart from its modules:${list}\n`
      logger.warn(
        `Leaving out ${path} (${ecosystem}), whose build failed${heldBack}No Socket facts are generated for ${aborted.length ? 'them' : 'it'}.`,
      )
    } else if (aborted.length) {
      logger.warn(
        `Not building ${aborted.length} ${ecosystem} build root(s) in or under ${displayPath(failure.root.dir)}: ${path} failed, and without it they cannot be told apart from its modules.`,
      )
    }
  }
  return outcomes
}

// A build root's own entry applies to nothing when another build loads it:
// that build resolves it with its own settings.
async function warnUnappliedEntry(
  candidate: Candidate,
  entryKey: string | undefined,
  loaderOf: () => Promise<{ path: string } | undefined>,
): Promise<void> {
  if (!entryKey) {
    return
  }
  const loader = await loaderOf()
  logger.warn(
    `${buildsSetting(entryKey)} in ${socketJsonPath(candidate.root.dir)} does not apply: ${loader?.path ?? 'another build'} builds ${buildRootPath(candidate.root)} with its own settings.`,
  )
}

async function heldMembers(
  projects: readonly FailedBuildProject[],
  scanRoot: string,
): Promise<HeldBack> {
  return {
    by: 'members',
    membership: await membershipOf(projects, scanRoot),
    unknownDirs: await Promise.all(
      projects
        .filter(p => p.modules === 'unknown')
        .map(p => realpathOrResolved(p.dir)),
    ),
  }
}

// Shared by a build root's listings and generation, so they run the same Coana,
// org and hints, and draw on one build time.
function runOptions(
  ctx: WalkContext,
  ecosystem: BuildTool,
  { root }: Candidate,
  dirConfig: EcosystemBuildConfig,
): SocketFactsRunOptions {
  return {
    ...socketFactsRunOptions(ecosystem, root, dirConfig, {
      context: ctx.context,
      // Relative to the scan root: a build can reach modules outside its own
      // directory (Maven `../x` modules, relocated Gradle projects).
      excludeBase: ctx.realCwd,
      excludePaths: ctx.excludePaths,
      hints: dsiHints(ctx.hints, root.dir),
    }),
    buildTime: rootBuildTime(
      ctx.buildTimeout,
      dirConfig.reachability?.build === 'compile',
    ),
    ignoreUnresolved: ctx.ignoreUnresolved ?? dirConfig.ignoreUnresolved,
    skipTooling: ctx.skipTooling ?? dirConfig.skipTooling,
    verbose: ctx.verbose || dirConfig.verbose,
  }
}

async function runCandidate(
  ctx: WalkContext,
  candidate: Candidate,
  options: SocketFactsRunOptions,
): Promise<Run | { failure: ResolutionFailure }> {
  // A run a later build turns out to cover is dropped before its facts are
  // placed.
  const run = await generateManifestFacts({ ...options, staged: true })
  if (run.status === 'failed') {
    return { failure: run.failure }
  }
  const result = run.status === 'generated' ? run.facts : undefined
  return {
    ...candidate,
    membership: result
      ? await membershipOf(result.projects, ctx.realCwd)
      : emptyMembership(),
    result,
  }
}

// Builds `root` unless earlier builds cover it, then adds what it loaded to
// `covered`.
export async function buildUncoveredRoot({
  config,
  context,
  covered,
  cwd,
  ecosystem,
  excludeBase,
  excludePaths,
  hints,
  root,
}: {
  config: EcosystemBuildConfig
  context?: SocketFactsContext | undefined
  covered: Membership
  // Where the build runs, as the user named it; `root.dir` by default.
  cwd?: string | undefined
  ecosystem: BuildTool
  excludeBase?: string | undefined
  excludePaths?: string[] | undefined
  hints?: BuildOptionHints | undefined
  root: BuildRoot
}): Promise<RunManifestFactsOutcome | 'covered'> {
  const options: SocketFactsRunOptions = {
    ...socketFactsRunOptions(ecosystem, root, config, {
      context,
      excludeBase,
      excludePaths,
      hints,
    }),
    cwd: cwd ?? root.dir,
  }
  if (await isRootCovered(covered, ecosystem, root, options)) {
    return 'covered'
  }
  const result = await runManifestFacts(options)
  if (result) {
    addMembership(covered, await membershipOf(result.projects))
  }
  return result
}

// A failure fails the walk only when no kept or skipped build loads it.
export async function generateRecursiveManifests({
  buildTimeout,
  context = {},
  cwd,
  directories,
  excludePaths,
  hints,
  ignoreUnresolved,
  purlTypes,
  skipTooling,
  verbose,
}: {
  // Every build root's, unset for none.
  buildTimeout: BuildTimeout | undefined
  // Without a work dir, the walk writes into one of its own.
  context?: SocketFactsContext | undefined
  cwd: string
  directories?: readonly string[] | undefined
  excludePaths?: string[] | undefined
  // Hints send the options the command takes no flag for to each build root's
  // socket.json.
  hints: CommandHints
  // When set, these override every build root's own socket.json setting.
  ignoreUnresolved?: boolean | undefined
  purlTypes?: readonly PURL_Type[] | undefined
  skipTooling?: boolean | undefined
  verbose: boolean
}): Promise<RecursiveManifestOutcome[]> {
  const rootSockJson = readOrDefaultSocketJson(cwd)
  // Candidate dirs come back realpath-resolved (findBuildToolCandidates); cwd
  // must match or every boundary/relative-path comparison below breaks as
  // soon as cwd contains a symlink (macOS /tmp -> /private/tmp, etc.).
  const realCwd = await realpathOrResolved(cwd)
  // A nested socket.json may re-enable an ecosystem the root disables, so the
  // per-root settings below decide skips, not this scan.
  const candidatesByTool = await findBuildToolCandidates({
    cwd,
    directories,
    excludePaths,
    purlTypes,
    socketConfig: loadSocketConfig(cwd),
    sockJson: withoutDisabledFlags(rootSockJson),
  })
  const resolveSettings = createBuildRootSettingsResolver()
  // Invalid settings fail the scan before any build runs.
  for (const { 0: tool, 1: roots } of candidatesByTool) {
    for (const root of roots) {
      reachabilityOf(context, tool, resolveSettings(tool, root))
    }
  }
  // A failure another build excuses, or the run goes on past, leaves the exit
  // code it set.
  const exitCodeBefore = process.exitCode

  const walk = async (workDir: SocketFactsWorkDir) => {
    const ctx: WalkContext = {
      buildTimeout,
      context: { ...context, workDir },
      excludePaths,
      hints,
      ignoreUnresolved,
      realCwd,
      resolveSettings,
      skipTooling,
      verbose,
    }
    const outcomes: RecursiveManifestOutcome[] = []
    for (const { 0: ecosystem, 1: roots } of candidatesByTool) {
      // eslint-disable-next-line no-await-in-loop
      outcomes.push(...(await walkTool(ctx, ecosystem, roots)))
    }
    return outcomes
  }
  const outcomes = context.workDir
    ? await walk(context.workDir)
    : await withTmpDir(
        'socket-facts-work-',
        async dir => await walk(await createSocketFactsWorkDir(dir, 'upload')),
      )

  if (!unskippedFailures(outcomes).length) {
    process.exitCode = exitCodeBefore
  }

  if (verbose) {
    logger.info(`Discovered ${outcomes.length} build-tool candidate(s).`)
  }

  return outcomes
}

// A failure of Coana, the backend or the CLI says nothing of the project, and
// would leave out every build root it hits: only the project's own is
// continued past.
export function isContinuable<
  T extends { blame?: ResolutionFailure['blame'] | undefined },
>(failure: T): failure is T & { blame: 'project' } {
  return failure.blame === 'project'
}

// A wrapper-preferred `bin` default is resolved per-root (`dir`, not `cwd`)
// since a wrapper script only exists at the actual build root. Exported for
// reuse by the recursive setup wizard's reactor-coverage pruning.
export function resolveEcosystemConfig(
  ecosystem: BuildTool,
  dir: string,
  sockJson: SocketJson,
): EcosystemBuildConfig {
  if (ecosystem === 'dotnet') {
    const config = sockJson.defaults?.manifest?.dotnet
    return {
      bin: config?.bin || resolveBuildToolBin('dotnet', dir),
      buildOpts: parseBuildToolOpts(config?.dotnetOpts ?? undefined),
      excludeConfigs: config?.excludeConfigs ?? '',
      ignoreUnresolved: envAsBoolean(config?.ignoreUnresolved),
      includeConfigs: config?.includeConfigs ?? '',
      javaHome: undefined,
      skipReason: getSkipReason(ecosystem, config),
      skipTooling: envAsBoolean(config?.skipTooling),
      verbose: envAsBoolean(config?.verbose),
    }
  }
  if (ecosystem === 'sbt') {
    const config = sockJson.defaults?.manifest?.sbt
    const bin = config?.bin ?? undefined
    return {
      bin: bin ?? 'sbt',
      buildOpts: parseBuildToolOpts(config?.sbtOpts ?? undefined),
      excludeConfigs: config?.excludeConfigs ?? '',
      ignoreUnresolved: envAsBoolean(config?.ignoreUnresolved),
      includeConfigs: config?.includeConfigs ?? '',
      javaHome: config?.javaHome ?? undefined,
      skipReason: getSkipReason(ecosystem, config),
      skipTooling: envAsBoolean(config?.skipTooling),
      verbose: envAsBoolean(config?.verbose),
    }
  }
  if (ecosystem === 'gradle') {
    const config = sockJson.defaults?.manifest?.gradle
    const bin = config?.bin ?? undefined
    return {
      bin: bin ? path.resolve(dir, bin) : resolveBuildToolBin('gradle', dir),
      buildOpts: parseBuildToolOpts(config?.gradleOpts ?? undefined),
      excludeConfigs: config?.excludeConfigs ?? '',
      ignoreUnresolved: envAsBoolean(config?.ignoreUnresolved),
      includeConfigs: config?.includeConfigs ?? '',
      javaHome: config?.javaHome ?? undefined,
      skipReason: getSkipReason(ecosystem, config),
      skipTooling: envAsBoolean(config?.skipTooling),
      verbose: envAsBoolean(config?.verbose),
    }
  }
  const config = sockJson.defaults?.manifest?.maven
  const bin = config?.bin ?? undefined
  return {
    bin: bin ?? resolveBuildToolBin('maven', dir),
    buildOpts: parseBuildToolOpts(config?.mavenOpts ?? undefined),
    excludeConfigs: config?.excludeConfigs ?? '',
    ignoreUnresolved: envAsBoolean(config?.ignoreUnresolved),
    includeConfigs: config?.includeConfigs ?? '',
    javaHome: config?.javaHome ?? undefined,
    skipReason: getSkipReason(ecosystem, config),
    skipTooling: envAsBoolean(config?.skipTooling),
    verbose: envAsBoolean(config?.verbose),
  }
}

// The failed build roots the run did not go on past.
export function unskippedFailures(
  outcomes: readonly RecursiveManifestOutcome[],
): RecursiveManifestOutcome[] {
  return outcomes.filter(o => o.status === 'failed' && !o.skipped)
}

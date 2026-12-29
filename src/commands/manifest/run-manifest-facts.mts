import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'

import semver from 'semver'

import { resolveBazelBinary } from './bazel/bin-detect.mts'
import {
  buildRootPath,
  looksLikeSbtBuild,
  resolveBuildToolBin,
} from './scripts/build-tool.mts'
import { SOCKET_JSON } from '../../constants.mts'
import { isSea } from '../../sea/runtime.mts'
import { spawnCoana } from '../../utils/coana/release.mts'
import { DISABLE_DEPENDENCY_DOWNLOADS_FLAG } from '../../utils/coana.mts'
import { getErrorMessageOr } from '../../utils/errors.mts'
import { failCommand } from '../../utils/fail-command.mts'
import { readJson, withTmpDir } from '../../utils/fs.mts'
import { logger } from '../../utils/logger.mts'
import { isRecord } from '../../utils/objects.mts'

import type { BuildRoot } from './discover-manifest-roots.mts'
import type { BuildTool } from './scripts/build-tool.mts'
import type { CResult } from '../../types.mts'
import type { ResolvedCoana } from '../../utils/coana/release.mts'
import type { ReachabilitySettings } from '../../utils/socket-json.mts'

export type BuildOption = 'excludeConfigs' | 'ignoreUnresolved' | 'verbose'

// Where the invoking command lets the user set each build option, so a remedy
// in Coana's failure report names something they can actually set.
export type BuildOptionHints = {
  excludePathsFlag?: string | undefined
  // The invoking command accepts these options as flags. Users set the rest in
  // `socketJson`.
  flags: ReadonlySet<BuildOption>
  // Wizard that writes `socketJson`.
  setupCommand: string
  socketJson: string
}

// What the invoking command takes as flags, for every build it generates.
export type CommandHints = Pick<BuildOptionHints, 'excludePathsFlag' | 'flags'>

// The first Coana release with `generate-socket-facts`.
const SOCKET_FACTS_MIN_COANA_VERSION = '15.15.4'

// The first Coana release whose `generate-socket-facts` takes
// `--disable-dependency-downloads`.
const OFFLINE_SOCKET_FACTS_MIN_COANA_VERSION = '15.15.8'

// The first Coana release whose `generate-socket-facts` request takes a build
// timeout.
const BUILD_TIMEOUT_MIN_COANA_VERSION = '15.15.11'

// The first Coana release whose `generate-socket-facts` request takes
// `includeTooling`.
const INCLUDE_TOOLING_MIN_COANA_VERSION = '15.15.11'

// Building the project for reachability analysis takes longer than resolving
// its dependencies.
export const DEFAULT_BUILD_TIMEOUT_SECONDS = 600
export const DEFAULT_COMPILE_BUILD_TIMEOUT_SECONDS = 1200

// How long all the build tool runs for one build root may take together, and
// the option that sets it. A Coana too old to apply a timeout the user set
// fails the command; the default goes only to a Coana that applies it.
export type BuildTimeout =
  | { flag: string; seconds: number; source: 'flag' }
  | { flag: string; source: 'default' }

// A build root's timeout, and what its Coana runs so far took of it.
export type RootBuildTime = {
  spentMs: number
  timeout: { flag: string; seconds: number; source: BuildTimeout['source'] }
}

export function rootBuildTime(
  timeout: BuildTimeout | undefined,
  compiles: boolean,
): RootBuildTime | undefined {
  if (!timeout) {
    return undefined
  }
  const seconds =
    timeout.source === 'flag'
      ? timeout.seconds
      : compiles
        ? DEFAULT_COMPILE_BUILD_TIMEOUT_SECONDS
        : DEFAULT_BUILD_TIMEOUT_SECONDS
  return { spentMs: 0, timeout: { ...timeout, seconds } }
}

// The first Coana that reports what a failed build read, and that marks for
// depscan only the files each build read, so a left-out root's manifest files
// are still scanned.
export const CONTINUE_ON_RESOLUTION_ERRORS_MIN_COANA_VERSION = '15.15.13'

export const DSI_SETUP_COMMAND =
  'socket manifest setup --dynamic-sbom-inference'

export const MANIFEST_SETUP_COMMAND = 'socket manifest setup'

export const EXCLUDE_PATHS_FLAG = '--exclude-paths'

const REACH_CONTINUE_ON_INSTALL_ERRORS_FLAG =
  '--reach-continue-on-install-errors'

// For a command that takes `--exclude-paths` and reads its other build options
// from socket.json.
export const EXCLUDE_PATHS_HINTS: CommandHints = {
  excludePathsFlag: EXCLUDE_PATHS_FLAG,
  flags: new Set(),
}

// Auto-manifest scans read every build option from the root socket.json.
export const AUTO_MANIFEST_HINTS: Omit<BuildOptionHints, keyof CommandHints> = {
  setupCommand: MANIFEST_SETUP_COMMAND,
  socketJson: SOCKET_JSON,
}

// The single-build manifest commands take every option as a flag.
const FLAG_HINTS: BuildOptionHints = {
  excludePathsFlag: EXCLUDE_PATHS_FLAG,
  flags: new Set<BuildOption>([
    'excludeConfigs',
    'ignoreUnresolved',
    'verbose',
  ]),
  setupCommand: MANIFEST_SETUP_COMMAND,
  socketJson: SOCKET_JSON,
}

// The CLI passes this build root's entry back to Coana unchanged.
export type SocketFactsSidecarEntry = {
  factsFile: string
  stateDir: string
}

// A directory socket-cli owns until the Coana run that reads it is done, and
// the entries of the build roots whose facts were kept.
export type SocketFactsWorkDir = {
  dir: string
  // By the facts file Coana places a root's facts at.
  entries: Map<string, SocketFactsSidecarEntry>
  // What the facts are for, as Coana's `--purpose` takes it: a fix or reachability resolution keeps the state its
  // Coana run reads.
  purpose: SocketFactsPurpose
}

type SocketFactsPurpose = 'upload' | 'fix' | 'reachability'

export type SocketFactsContext = {
  // The Coana that reads `workDir` must be the one that wrote it.
  coanaVersion?: string | undefined
  // The run goes on past a build root whose own build fails, so Coana must
  // report what the build's tool read of it.
  continueOnResolutionErrors?: boolean | undefined
  disableDependencyDownloads?: boolean | undefined
  orgSlug?: string | undefined
  silence?: boolean | undefined
  workDir?: SocketFactsWorkDir | undefined
}

// A project the build loaded, with absolute paths. Gradle reports a project's
// build file even when absent.
export type SocketFactsProject = { buildFiles: string[]; dir: string }

// A project of a failed build, and whether its build tool read the modules it
// aggregates.
export type FailedBuildProject = SocketFactsProject & {
  modules: 'known' | 'unknown'
}

// `project`: the build's own failure, with what its tool read (unreported by an
// older Coana); `other`: a failure of Coana, Socket's backend or the CLI.
export type ResolutionFailure =
  | {
      blame: 'project'
      projects: FailedBuildProject[] | 'unreported'
      reason: string
    }
  | { blame: 'other'; reason: string }

export type RunManifestFactsResult = {
  // Where Coana wrote the facts: in the work dir with one, else `targetPath`.
  factsPath: string
  projects: SocketFactsProject[]
  sidecarEntry?: SocketFactsSidecarEntry | undefined
  targetPath: string
}

// `null` = a real failure (crash, missing config, blocking unresolved
// dependency); `undefined` = genuinely nothing to resolve, not a failure.
export type RunManifestFactsOutcome = RunManifestFactsResult | null | undefined

// The request `coana generate-socket-facts --request` reads, of the contract
// version it states.
type SocketFactsRequest = {
  contract: typeof SOCKET_FACTS_REQUEST_CONTRACT
  config: {
    bin?: string | undefined
    buildOpts: string[]
    excludeConfigs?: string | undefined
    ignoreUnresolved: boolean
    includeConfigs?: string | undefined
    javaHome?: string | undefined
    reachability?: ReachabilitySettings | undefined
    // Bazel only: the target patterns to resolve.
    targets?: string[] | undefined
    verbose: boolean
  }
  buildTimeout?: { seconds: number; spentMs: number } | undefined
  excludeBase: string
  excludePaths?: string[] | undefined
  hints: Omit<BuildOptionHints, 'flags'> & {
    buildTimeoutFlag?: string | undefined
    // Reachability scans only: reachability cannot install a dependency that
    // `ignoreUnresolved` lets through, so it must be told to continue too.
    continueOnInstallErrorsFlag?: string | undefined
    flags: BuildOption[]
  }
  includeTooling?: true | undefined
  root: BuildRoot
  tool: BuildTool | 'bazel'
}

const SOCKET_FACTS_REQUEST_CONTRACT = 1

type CoanaFailure = {
  blame: 'backend' | 'coana' | 'customer'
  // Only of a customer's failure, from a Coana that reports what a failed
  // build read; read as FailedBuildProject[] once checked.
  projects?: unknown
  reason: string
  status: 'failed'
}

type SocketFactsResult =
  | (RunManifestFactsResult & { status: 'generated' })
  | { status: 'empty' }
  | CoanaFailure

// What a build root's run gave: its facts, nothing to resolve, or a failure.
export type ManifestFactsRun =
  | { facts: RunManifestFactsResult; status: 'generated' }
  | { status: 'empty' }
  | { failure: ResolutionFailure; status: 'failed' }

type SolutionMembers =
  | { members: string[] | null; status: 'members' }
  | { status: 'failed' }

type ProjectList =
  | { projects: SocketFactsProject[]; status: 'listed' }
  | CoanaFailure

function purposeOf({ workDir }: SocketFactsContext): SocketFactsPurpose {
  return workDir?.purpose ?? 'upload'
}

export function coanaReadsFacts(context: SocketFactsContext): boolean {
  return purposeOf(context) !== 'upload'
}

// Only a reachability scan reads the builds' socket.json reachability settings.
export function readsReachabilitySettings(
  context: SocketFactsContext | undefined,
): boolean {
  return context !== undefined && purposeOf(context) === 'reachability'
}

async function readResult<T>(
  resultFile: string,
): Promise<{ error?: string | undefined; result: T | undefined }> {
  if (!existsSync(resultFile)) {
    return { result: undefined }
  }
  try {
    return { result: (await readJson(resultFile)) as T }
  } catch (e) {
    return {
      error: `Coana's result is unreadable (${getErrorMessageOr(e, String(e))})`,
      result: undefined,
    }
  }
}

function cliFailed(reason: string): ManifestFactsRun {
  process.exitCode = 1
  return { ...logCliFailure(reason), status: 'failed' }
}

function isFailedBuildProject(value: unknown): value is FailedBuildProject {
  if (!isRecord(value)) {
    return false
  }
  const { buildFiles, dir, modules } = value
  return (
    typeof dir === 'string' &&
    Array.isArray(buildFiles) &&
    buildFiles.every(file => typeof file === 'string') &&
    (modules === 'known' || modules === 'unknown')
  )
}

// Logs a failure of the CLI or Coana that Coana could not report.
function logCliFailure(reason: string): { failure: ResolutionFailure } {
  logger.fail(reason)
  return { failure: { blame: 'other', reason } }
}

function minimumCoanaVersion(
  context: SocketFactsContext,
  buildTime: RootBuildTime | undefined,
): string {
  return [
    SOCKET_FACTS_MIN_COANA_VERSION,
    ...(context.disableDependencyDownloads
      ? [OFFLINE_SOCKET_FACTS_MIN_COANA_VERSION]
      : []),
    ...(buildTime?.timeout.source === 'flag'
      ? [BUILD_TIMEOUT_MIN_COANA_VERSION]
      : []),
    ...(context.continueOnResolutionErrors
      ? [CONTINUE_ON_RESOLUTION_ERRORS_MIN_COANA_VERSION]
      : []),
  ].reduce((a, b) => (semver.gt(b, a) ? b : a))
}

// Defaults go only to a Coana that applies them.
function requestFor(
  { includeTooling, ...rest }: SocketFactsRequest,
  buildTime: RootBuildTime | undefined,
  coana: ResolvedCoana,
): SocketFactsRequest {
  const request =
    includeTooling && coana.atLeast(INCLUDE_TOOLING_MIN_COANA_VERSION)
      ? { ...rest, includeTooling }
      : rest
  if (!buildTime || !coana.atLeast(BUILD_TIMEOUT_MIN_COANA_VERSION)) {
    return request
  }
  const { spentMs, timeout } = buildTime
  return {
    ...request,
    buildTimeout: { seconds: timeout.seconds, spentMs },
    hints: { ...request.hints, buildTimeoutFlag: timeout.flag },
  }
}

// What a failed build read decides which build roots it holds back, so a list
// that is not Coana's documented shape is Coana's failure, not the project's.
function resolutionFailureOf(result: CoanaFailure): ResolutionFailure {
  if (result.blame !== 'customer') {
    return { blame: 'other', reason: result.reason }
  }
  const { projects } = result
  if (projects === undefined || (Array.isArray(projects) && !projects.length)) {
    return { blame: 'project', projects: 'unreported', reason: result.reason }
  }
  if (!Array.isArray(projects) || !projects.every(isFailedBuildProject)) {
    // Coana logged its reason.
    logger.fail(
      'Coana reported the projects of a failed build in a form the CLI cannot read. This is a Coana bug; please report it to Socket.',
    )
    return { blame: 'other', reason: result.reason }
  }
  return { blame: 'project', projects, reason: result.reason }
}

// Each run for a root draws on the root's build time, which socket-cli counts
// from when Coana starts, after it is downloaded.
async function runGenerateSocketFacts<T>(
  request: SocketFactsRequest,
  flags: string[],
  context: SocketFactsContext,
  buildTime: RootBuildTime | undefined,
): Promise<{ message?: string | undefined; result: T | undefined }> {
  const offline = !!context.disableDependencyDownloads
  return await withTmpDir('socket-facts-request-', async tmpDir => {
    const requestFile = path.join(tmpDir, 'request.json')
    const resultFile = path.join(tmpDir, 'result.json')
    let started: number | undefined
    const spawned = await spawnCoana(
      [
        'generate-socket-facts',
        '--request',
        requestFile,
        '--output-file',
        resultFile,
        ...flags,
        ...(offline ? [DISABLE_DEPENDENCY_DOWNLOADS_FLAG] : []),
      ],
      context.orgSlug,
      {
        async beforeSpawn(coana) {
          await fs.writeFile(
            requestFile,
            JSON.stringify(requestFor(request, buildTime, coana)),
            'utf8',
          )
          started = performance.now()
        },
        coanaVersion: context.coanaVersion,
        minimumVersion: minimumCoanaVersion(context, buildTime),
        silence: context.silence,
        // Redirect Coana's logs to stderr to keep stdout machine-readable.
        stdio: context.silence ? 'pipe' : ['inherit', 2, 'inherit'],
      },
    )
    if (buildTime && started !== undefined) {
      // Coana takes whole milliseconds.
      buildTime.spentMs += Math.round(performance.now() - started)
    }
    const { error, result } = await readResult<T>(resultFile)
    const failure = spawned.ok
      ? undefined
      : [spawned.message, spawned.cause].filter(Boolean).join(': ')
    return {
      message: [failure, error].filter(Boolean).join('; ') || undefined,
      result,
    }
  })
}

export type SocketFactsRequestOptions = {
  bin?: string | undefined
  buildOpts: string[]
  // Shared by every Coana run for the build root; unset, the runs have no
  // timeout.
  buildTime?: RootBuildTime | undefined
  cwd: string
  ecosystem: BuildTool
  // The file in `cwd` to build: Maven's POM (unset leaves Maven's default),
  // dotnet's solution or project (required).
  entryFile?: string | undefined
  // A build can include modules outside its directory, so exclusions are
  // relative to this base. Defaults to `cwd`.
  excludeBase?: string | undefined
  excludeConfigs?: string | undefined
  excludePaths?: string[] | undefined
  hints?: BuildOptionHints | undefined
  ignoreUnresolved?: boolean | undefined
  includeConfigs?: string | undefined
  // As written: Coana expands `$VAR` references itself.
  javaHome?: string | undefined
  reachability?: ReachabilitySettings | undefined
  // Leave out the build's own tooling (build plugins and extensions, sbt
  // meta-builds, MSBuild project SDKs, .NET local tools), resolved otherwise.
  skipTooling?: boolean | undefined
  verbose?: boolean | undefined
}

export type SocketFactsRunOptions = SocketFactsRequestOptions & {
  context?: SocketFactsContext | undefined
}

// Check SOCKET_CLI_*_PATH, then `bin`, the project wrapper and PATH.
// Standalone JVM builds require SOCKET_CLI_*_PATH because the CLI ships without
// JVM tooling.
function toSocketFactsRequest(
  { bin, ecosystem, ...options }: SocketFactsRequestOptions,
  context: SocketFactsContext,
): CResult<SocketFactsRequest> {
  let resolvedBin: string
  try {
    resolvedBin = resolveBuildToolBin(
      ecosystem,
      options.cwd,
      bin || undefined,
      ecosystem !== 'dotnet' && isSea(),
    )
  } catch (e) {
    return {
      ok: false,
      message: `Could not run the ${ecosystem} build tool`,
      cause: getErrorMessageOr(e, String(e)),
    }
  }
  return {
    ok: true,
    data: socketFactsRequest(
      { ...options, bin: resolvedBin, tool: ecosystem },
      context,
    ),
  }
}

function socketFactsRequest(
  {
    bin,
    buildOpts,
    cwd,
    entryFile,
    excludeBase,
    excludeConfigs,
    excludePaths,
    hints = FLAG_HINTS,
    ignoreUnresolved = false,
    includeConfigs,
    javaHome,
    reachability,
    skipTooling = false,
    targets,
    tool,
    verbose = false,
  }: Omit<SocketFactsRequestOptions, 'bin' | 'ecosystem'> & {
    bin: string
    targets?: string[] | undefined
    tool: SocketFactsRequest['tool']
  },
  context: SocketFactsContext,
): SocketFactsRequest {
  return {
    contract: SOCKET_FACTS_REQUEST_CONTRACT,
    config: {
      bin,
      buildOpts,
      ...(excludeConfigs ? { excludeConfigs } : {}),
      ignoreUnresolved,
      ...(includeConfigs ? { includeConfigs } : {}),
      ...(javaHome && tool !== 'dotnet' ? { javaHome } : {}),
      ...(reachability ? { reachability } : {}),
      ...(targets ? { targets } : {}),
      verbose,
    },
    excludeBase: path.resolve(excludeBase ?? cwd),
    ...(excludePaths?.length ? { excludePaths } : {}),
    hints: requestHints(hints, context),
    ...(skipTooling ? {} : { includeTooling: true }),
    root: { dir: path.resolve(cwd), ...(entryFile ? { entryFile } : {}) },
    tool,
  }
}

function requestHints(
  hints: BuildOptionHints,
  context: SocketFactsContext,
): SocketFactsRequest['hints'] {
  return {
    ...hints,
    ...(purposeOf(context) === 'reachability'
      ? { continueOnInstallErrorsFlag: REACH_CONTINUE_ON_INSTALL_ERRORS_FLAG }
      : {}),
    flags: [...hints.flags].sort(),
  }
}

// The work directory must outlive the Coana run that reads it.
export async function createSocketFactsWorkDir(
  dir: string,
  purpose: SocketFactsPurpose,
): Promise<SocketFactsWorkDir> {
  await fs.mkdir(dir, { recursive: true })
  return { dir, entries: new Map(), purpose }
}

// Puts a kept build root's facts where they belong, and keeps its sidecar
// entry for the Coana run that reads `workDir`.
export async function keepFacts(
  workDir: SocketFactsWorkDir | undefined,
  { factsPath, sidecarEntry, targetPath }: RunManifestFactsResult,
): Promise<void> {
  if (factsPath !== targetPath) {
    await fs.copyFile(factsPath, targetPath)
  }
  if (workDir && sidecarEntry) {
    workDir.entries.set(targetPath, sidecarEntry)
  }
}

type MemberListing = { members: string[] | undefined; timedOut: boolean }

// Shared by every build root, pending listings included.
const listingsByRequest = new Map<string, Promise<MemberListing>>()
// Listings that ran out of a root's build time, which only that root reuses.
const timedOutByBuildTime = new WeakMap<RootBuildTime, Set<string>>()

// Coana counts less of a run than socket-cli does, so a run Coana stopped at
// the timeout always leaves the root's time spent.
function isSpent(
  buildTime: RootBuildTime | undefined,
): buildTime is RootBuildTime {
  const seconds = buildTime?.timeout.seconds
  return !!seconds && buildTime.spentMs >= seconds * 1000
}

// The projects a dotnet solution builds. Undefined when the SDK cannot read
// it, so a readable twin may stand in; empty when the listing fails, which the
// build itself then reports.
export async function listDotnetSolutionMembers({
  context = {},
  ...options
}: Omit<SocketFactsRequestOptions, 'ecosystem'> & {
  context?: SocketFactsContext | undefined
}): Promise<string[] | undefined> {
  const bin = resolveBuildToolBin('dotnet', options.cwd, options.bin)
  const request = socketFactsRequest(
    { ...options, bin, tool: 'dotnet' },
    context,
  )
  const { buildTime } = options
  // Different Coana releases can list the same solution differently.
  const key = JSON.stringify([context.coanaVersion, request])
  if (buildTime && timedOutByBuildTime.get(buildTime)?.has(key)) {
    return []
  }
  const pending = listingsByRequest.get(key)
  const listed = pending && (await pending)
  if (listed && !listed.timedOut) {
    return listed.members
  }
  const listing = (async (): Promise<MemberListing> => {
    const { result } = await runGenerateSocketFacts<SolutionMembers>(
      request,
      ['--list-members'],
      context,
      buildTime,
    )
    if (result?.status === 'members') {
      return { members: result.members ?? undefined, timedOut: false }
    }
    if (isSpent(buildTime)) {
      const timedOut = timedOutByBuildTime.get(buildTime) ?? new Set()
      timedOutByBuildTime.set(buildTime, timedOut.add(key))
      return { members: [], timedOut: true }
    }
    return { members: [], timedOut: false }
  })()
  listingsByRequest.set(key, listing)
  return (await listing).members
}

// Lists projects without resolving dependencies.
export async function listBuildProjects({
  context = {},
  ...options
}: SocketFactsRunOptions): Promise<
  SocketFactsProject[] | { failure: ResolutionFailure }
> {
  const { cwd, ecosystem, entryFile } = options
  const request = toSocketFactsRequest(options, context)
  if (!request.ok) {
    return logCliFailure(`${request.message}: ${request.cause}`)
  }
  const { message, result } = await runGenerateSocketFacts<ProjectList>(
    request.data,
    ['--list-projects'],
    context,
    options.buildTime,
  )
  if (!result) {
    return logCliFailure(
      `Could not list the projects of the ${ecosystem} build at \`${buildRootPath({ dir: cwd, entryFile })}\`${message ? `: ${message}` : '.'}`,
    )
  }
  // Coana logged the reason of a failure.
  return result.status === 'listed'
    ? result.projects
    : { failure: resolutionFailureOf(result) }
}

// Failures set a nonzero exit code. Coana reports build failures.
// A staged run leaves its facts in the work directory for keepFacts to place.
async function runSocketFactsRequest(
  request: SocketFactsRequest,
  // Names the build in a failure Coana could not report.
  build: string,
  context: SocketFactsContext,
  staged: boolean,
  buildTime: RootBuildTime | undefined,
): Promise<ManifestFactsRun> {
  const { workDir } = context
  const { message, result } = await runGenerateSocketFacts<SocketFactsResult>(
    request,
    [
      '--purpose',
      purposeOf(context),
      ...(workDir ? ['--work-dir', workDir.dir] : []),
    ],
    context,
    buildTime,
  )

  if (!result) {
    return cliFailed(
      `Could not generate Socket facts for ${build}${message ? `: ${message}` : '.'}`,
    )
  }
  if (result.status === 'failed') {
    // Coana logged the reason.
    process.exitCode = 1
    return { failure: resolutionFailureOf(result), status: 'failed' }
  }
  if (result.status === 'empty') {
    return { status: 'empty' }
  }
  if (coanaReadsFacts(context) && !result.sidecarEntry) {
    return cliFailed(
      `Coana returned no sidecar entry for \`${result.targetPath}\`, which reachability analysis and socket fix need. This is a Coana bug; please report it to Socket.`,
    )
  }
  const facts: RunManifestFactsResult = {
    factsPath: result.factsPath,
    projects: result.projects,
    sidecarEntry: result.sidecarEntry,
    targetPath: result.targetPath,
  }
  if (!staged) {
    await keepFacts(workDir, facts)
  }
  return { facts, status: 'generated' }
}

// runManifestFacts, with why a failed run failed.
export async function generateManifestFacts({
  context = {},
  staged = false,
  ...options
}: SocketFactsRunOptions & {
  staged?: boolean | undefined
}): Promise<ManifestFactsRun> {
  const { cwd, ecosystem, entryFile } = options
  if (ecosystem === 'sbt' && !looksLikeSbtBuild(cwd)) {
    return cliFailed(
      `No sbt build found at \`${cwd}\` (expected a build.sbt file or a project directory).`,
    )
  }

  const request = toSocketFactsRequest(options, context)
  if (!request.ok) {
    return cliFailed(`${request.message}: ${request.cause}`)
  }
  return await runSocketFactsRequest(
    request.data,
    `the ${ecosystem} project at \`${buildRootPath({ dir: cwd, entryFile })}\``,
    context,
    staged,
    options.buildTime,
  )
}

export async function runManifestFacts(
  options: SocketFactsRunOptions & { staged?: boolean | undefined },
): Promise<RunManifestFactsOutcome> {
  const run = await generateManifestFacts(options)
  return run.status === 'generated'
    ? run.facts
    : run.status === 'empty'
      ? undefined
      : null
}

// For reachability the targets are compiled, as Bazel makes their jars only
// when it builds them.
export async function runBazelFacts({
  context = {},
  flags,
  root,
  targets,
}: {
  context?: SocketFactsContext | undefined
  flags: string[]
  root: string
  targets: string[]
}): Promise<RunManifestFactsOutcome> {
  let bin: string
  try {
    // `--bazel` selects a Bazel scan here, naming no binary.
    bin = await resolveBazelBinary(undefined, process.env, root, null)
  } catch (e) {
    failCommand(getErrorMessageOr(e, 'Could not find Bazel'))
    return null
  }
  const dir = path.resolve(root)
  const run = await runSocketFactsRequest(
    socketFactsRequest(
      {
        bin,
        buildOpts: flags,
        cwd: dir,
        // Scan create takes none of the hinted options as flags, and no path is
        // excluded.
        hints: { ...AUTO_MANIFEST_HINTS, flags: new Set() },
        ...(purposeOf(context) === 'reachability'
          ? { reachability: { build: 'compile' } }
          : {}),
        // Coana resolves no tooling for Bazel.
        skipTooling: true,
        targets,
        tool: 'bazel',
      },
      context,
    ),
    `the Bazel targets ${targets.join(' ')} at \`${dir}\``,
    context,
    false,
    undefined,
  )
  if (run.status === 'empty') {
    failCommand(
      `Coana found no projects or dependencies in the Bazel targets ${targets.join(' ')}.`,
    )
    return null
  }
  return run.status === 'generated' ? run.facts : null
}

// What `--socket-facts-sidecar` reads for the kept build roots.
export function socketFactsSidecar(
  workDir: SocketFactsWorkDir,
): SocketFactsSidecarEntry[] {
  return [...workDir.entries.values()]
}

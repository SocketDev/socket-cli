import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'

import {
  buildRootPath,
  looksLikeSbtBuild,
  resolveBuildToolBin,
} from './scripts/build-tool.mts'
import { SOCKET_JSON } from '../../constants.mts'
import { isSea } from '../../sea/runtime.mts'
import { spawnCoana } from '../../utils/coana/release.mts'
import { getErrorMessageOr } from '../../utils/errors.mts'
import { readJson, withTmpDir } from '../../utils/fs.mts'
import { getOrInsert } from '../../utils/get-or-insert.mts'
import { logger } from '../../utils/logger.mts'

import type { BuildRoot } from './discover-manifest-roots.mts'
import type { BuildTool } from './scripts/build-tool.mts'
import type { CResult } from '../../types.mts'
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

export const DSI_SETUP_COMMAND =
  'socket manifest setup --dynamic-sbom-inference'

export const EXCLUDE_PATHS_FLAG = '--exclude-paths'

const REACH_CONTINUE_ON_INSTALL_ERRORS_FLAG =
  '--reach-continue-on-install-errors'

// For a command that takes `--exclude-paths` and reads its other build options
// from socket.json.
export const EXCLUDE_PATHS_HINTS: CommandHints = {
  excludePathsFlag: EXCLUDE_PATHS_FLAG,
  flags: new Set(),
}

// The single-build manifest commands take every option as a flag.
const FLAG_HINTS: BuildOptionHints = {
  excludePathsFlag: EXCLUDE_PATHS_FLAG,
  flags: new Set<BuildOption>([
    'excludeConfigs',
    'ignoreUnresolved',
    'verbose',
  ]),
  setupCommand: 'socket manifest setup',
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
  // Resolve from the build tools' own caches only, as the reachability run
  // that reads the facts analyses only what is installed.
  disableDependencyDownloads?: boolean | undefined
  orgSlug?: string | undefined
  workDir?: SocketFactsWorkDir | undefined
}

// A project the build loaded, with absolute paths. Gradle reports a project's
// build file even when absent.
export type SocketFactsProject = { buildFiles: string[]; dir: string }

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
    verbose: boolean
  }
  excludeBase: string
  excludePaths?: string[] | undefined
  hints: Omit<BuildOptionHints, 'flags'> & {
    // Reachability scans only: reachability cannot install a dependency that
    // `ignoreUnresolved` lets through, so it must be told to continue too.
    continueOnInstallErrorsFlag?: string | undefined
    flags: BuildOption[]
  }
  root: BuildRoot
  tool: BuildTool
}

const SOCKET_FACTS_REQUEST_CONTRACT = 1

type SocketFactsResult =
  | (RunManifestFactsResult & { status: 'generated' })
  | { status: 'empty' }
  | { status: 'failed' }

type SolutionMembers =
  | { members: string[] | null; status: 'members' }
  | { status: 'failed' }

type ProjectList =
  | { projects: SocketFactsProject[]; status: 'listed' }
  | { status: 'failed' }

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

async function runGenerateSocketFacts<T>(
  request: SocketFactsRequest,
  flags: string[],
  context: SocketFactsContext,
): Promise<{ message?: string | undefined; result: T | undefined }> {
  return await withTmpDir('socket-facts-request-', async tmpDir => {
    const requestFile = path.join(tmpDir, 'request.json')
    const resultFile = path.join(tmpDir, 'result.json')
    await fs.writeFile(requestFile, JSON.stringify(request), 'utf8')
    const spawned = await spawnCoana(
      [
        'generate-socket-facts',
        '--request',
        requestFile,
        '--output-file',
        resultFile,
        ...flags,
        ...(context.disableDependencyDownloads
          ? ['--disable-dependency-downloads']
          : []),
      ],
      context.orgSlug,
      {
        coanaVersion: context.coanaVersion,
        minimumVersion: context.disableDependencyDownloads
          ? OFFLINE_SOCKET_FACTS_MIN_COANA_VERSION
          : SOCKET_FACTS_MIN_COANA_VERSION,
        // Redirect Coana's logs to stderr to keep the command's stdout
        // machine-readable.
        stdio: ['inherit', 2, 'inherit'],
      },
    )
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
  verbose?: boolean | undefined
}

export type SocketFactsRunOptions = SocketFactsRequestOptions & {
  context?: SocketFactsContext | undefined
}

// Check SOCKET_CLI_*_PATH, then `bin`, the project wrapper and PATH.
// Standalone JVM builds require SOCKET_CLI_*_PATH because the CLI ships without
// JVM tooling.
function toSocketFactsRequest(
  {
    bin,
    buildOpts,
    cwd,
    ecosystem,
    entryFile,
    excludeBase,
    excludeConfigs,
    excludePaths,
    hints = FLAG_HINTS,
    ignoreUnresolved = false,
    includeConfigs,
    javaHome,
    reachability,
    verbose = false,
  }: SocketFactsRequestOptions,
  context: SocketFactsContext,
): CResult<SocketFactsRequest> {
  let resolvedBin: string
  try {
    resolvedBin = resolveBuildToolBin(
      ecosystem,
      cwd,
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
    data: {
      contract: SOCKET_FACTS_REQUEST_CONTRACT,
      config: {
        bin: resolvedBin,
        buildOpts,
        ...(excludeConfigs ? { excludeConfigs } : {}),
        ignoreUnresolved,
        ...(includeConfigs ? { includeConfigs } : {}),
        ...(javaHome && ecosystem !== 'dotnet' ? { javaHome } : {}),
        ...(reachability ? { reachability } : {}),
        verbose,
      },
      excludeBase: path.resolve(excludeBase ?? cwd),
      ...(excludePaths?.length ? { excludePaths } : {}),
      hints: {
        ...hints,
        ...(purposeOf(context) === 'reachability'
          ? {
              continueOnInstallErrorsFlag:
                REACH_CONTINUE_ON_INSTALL_ERRORS_FLAG,
            }
          : {}),
        flags: [...hints.flags].sort(),
      },
      root: { dir: path.resolve(cwd), ...(entryFile ? { entryFile } : {}) },
      tool: ecosystem,
    },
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

const membersByRequest = new Map<string, Promise<string[] | undefined>>()

// The projects a dotnet solution builds. Undefined when the SDK cannot read
// it, so a readable twin may stand in; empty when the listing fails, which the
// build itself then reports.
export async function listDotnetSolutionMembers({
  context = {},
  ...options
}: Omit<SocketFactsRequestOptions, 'ecosystem'> & {
  context?: SocketFactsContext | undefined
}): Promise<string[] | undefined> {
  const request = toSocketFactsRequest(
    { ...options, ecosystem: 'dotnet' },
    context,
  )
  if (!request.ok) {
    // Left for the build itself to report.
    return []
  }
  return await getOrInsert(
    membersByRequest,
    // Different Coana releases can list the same solution differently.
    JSON.stringify([context.coanaVersion, request.data]),
    async () => {
      const { result } = await runGenerateSocketFacts<SolutionMembers>(
        request.data,
        ['--list-members'],
        context,
      )
      if (result?.status !== 'members') {
        return []
      }
      return result.members ?? undefined
    },
  )
}

// Lists projects without resolving dependencies.
// A failed listing reports the reason and returns undefined.
export async function listBuildProjects({
  context = {},
  ...options
}: SocketFactsRunOptions): Promise<SocketFactsProject[] | undefined> {
  const { cwd, ecosystem, entryFile } = options
  const request = toSocketFactsRequest(options, context)
  if (!request.ok) {
    logger.fail(`${request.message}: ${request.cause}`)
    return undefined
  }
  const { message, result } = await runGenerateSocketFacts<ProjectList>(
    request.data,
    ['--list-projects'],
    context,
  )
  if (!result) {
    logger.fail(
      `Could not list the projects of the ${ecosystem} build at \`${buildRootPath({ dir: cwd, entryFile })}\`${message ? `: ${message}` : '.'}`,
    )
    return undefined
  }
  return result.status === 'listed' ? result.projects : undefined
}

// Failures set a nonzero exit code. Coana reports build failures.
// A staged run leaves its facts in the work directory for keepFacts to place.
export async function runManifestFacts({
  context = {},
  staged = false,
  ...options
}: SocketFactsRunOptions & {
  staged?: boolean | undefined
}): Promise<RunManifestFactsOutcome> {
  const { cwd, ecosystem, entryFile } = options
  if (ecosystem === 'sbt' && !looksLikeSbtBuild(cwd)) {
    process.exitCode = 1
    logger.fail(
      `No sbt build found at \`${cwd}\` (expected a build.sbt file or a project directory).`,
    )
    return null
  }

  const request = toSocketFactsRequest(options, context)
  if (!request.ok) {
    process.exitCode = 1
    logger.fail(`${request.message}: ${request.cause}`)
    return null
  }

  const { workDir } = context
  const { message, result } = await runGenerateSocketFacts<SocketFactsResult>(
    request.data,
    [
      '--purpose',
      purposeOf(context),
      ...(workDir ? ['--work-dir', workDir.dir] : []),
    ],
    context,
  )

  if (!result || result.status === 'failed') {
    process.exitCode = 1
    if (!result) {
      logger.fail(
        `Could not generate Socket facts for the ${ecosystem} project at \`${buildRootPath({ dir: cwd, entryFile })}\`${message ? `: ${message}` : '.'}`,
      )
    }
    return null
  }
  if (result.status === 'empty') {
    return undefined
  }
  if (coanaReadsFacts(context) && !result.sidecarEntry) {
    process.exitCode = 1
    logger.fail(
      `Coana returned no sidecar entry for \`${result.targetPath}\`, which reachability analysis and socket fix need. This is a Coana bug; please report it to Socket.`,
    )
    return null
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
  return facts
}

// What `--socket-facts-sidecar` reads for the kept build roots.
export function socketFactsSidecar(
  workDir: SocketFactsWorkDir,
): SocketFactsSidecarEntry[] {
  return [...workDir.entries.values()]
}

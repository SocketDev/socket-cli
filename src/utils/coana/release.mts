/**
 * Coana CLI releases for Socket CLI.
 * Runs the Coana CLI from the cache that Coana and the Socket CLIs share, and
 * downloads it from the Socket API when the cache lacks it. "Launching Coana"
 * in coana-package-manager's packages/cli/docs/gcs-releases.md specifies the
 * steps.
 *
 * Key Functions:
 * - spawnCoana: Run the Coana CLI for a version spec
 *
 * Cache:
 * - Only the packaged coana-cache.mjs reads or writes it
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import semver from 'semver'
import { extract as extractTar } from 'tar'

import { getDefaultOrgSlug } from '../../commands/ci/fetch-default-org-slug.mts'
import constants, {
  COANA_CLI_VERSION,
  ERROR_UNABLE_RESOLVE_ORG,
  SOCKET_CLI_API_TOKEN_VARIABLES,
} from '../../constants.mts'
import {
  COANA_CACHE_FILENAME,
  coanaCacheDistPath,
  coanaCliWrapperPath,
} from '../../paths/coana.mts'
import { hasEmbeddedCoana, withEmbeddedCoana } from '../../sea/coana.mts'
import {
  cleanupBundledTool,
  getBundledTool,
  isSea,
  runEmbeddedJsTool,
} from '../../sea/runtime.mts'
import { apiFetch, sendApiRequest } from '../api.mts'
import { debugDir, debugFn } from '../debug.mts'
import { InputError, errorMessage } from '../errors.mts'
import { withTmpDir } from '../fs.mts'
import { logger } from '../logger.mts'
import {
  getCliUserAgent,
  getDefaultApiBaseUrl,
  getDefaultProxyUrl,
  resolveDefaultApiToken,
} from '../sdk.mts'
import { spawn } from '../spawn.mts'
import { parseUrl } from '../url.mts'

import type { CResult } from '../../types.mts'
import type { SpawnOptions } from '../spawn.mts'
import type { Spinner } from '../spinner.mts'

type CoanaArtifacts = {
  cli: CoanaComponent
  version: string
}

type CoanaCacheResult = {
  exitCode: number
  stderr: string
  stdout: string
}

type CoanaComponent = {
  sha256: string
  size: number
  url: URL
}

type CoanaDownload = { ok: true } | { ok: false; status: number }

/**
 * The URL to download a signed URL from. Throws when SOCKET_COANA_MIRROR_URL
 * is set and the signed URL lies outside the bucket it mirrors.
 */
type CoanaDownloadUrl = (signedUrl: URL) => URL

// The Coana about to run. A local one counts as new enough for anything.
export type ResolvedCoana = { atLeast: (version: string) => boolean }

type CoanaSpawnOptions = {
  // Prepares what the command passes by what the Coana that runs it reads.
  beforeSpawn?: ((coana: ResolvedCoana) => Promise<void>) | undefined
  coanaVersion?: string | undefined
  cwd?: string | URL | undefined
  env?: Record<string, string | undefined> | undefined
  // The resolved Coana release must meet the minimum version for this command.
  minimumVersion?: string | undefined
  repoName?: string | undefined
  spinner?: Spinner | undefined
  stdio?: SpawnOptions['stdio'] | undefined
}

const CACHE_NOT_WRITABLE_EXIT_CODE = 3
// SOCKET_COANA_MIRROR_URL replaces this prefix of the signed URLs.
const COANA_BUCKET_URL = 'https://storage.googleapis.com/socket-coana-cli/'
// Where Coana's subcommands write their full logs, in folders they create
// under the temp directory.
const COANA_LOG_LOCATIONS = [
  { dirPrefix: 'coana-cli-', file: 'coana-log.txt' },
  {
    dirPrefix: 'compute-fixes-and-upgrade-purls-',
    file: 'compute-fixes-and-upgrade-purls.log',
  },
] as const
const COMPONENT = 'cli'
// Bounds a stalled download without capping a slow one that still progresses.
const DOWNLOAD_IDLE_TIMEOUT_MS = 60_000
// Kernels stamp mtimes from a coarse clock that can trail Date.now() by a tick.
const MTIME_CLOCK_SLACK_MS = 1_000
const NOT_CACHED_EXIT_CODE = 4
const SHA256_REGEXP = /^[0-9a-f]{64}$/
const TOKEN_VARIABLES: ReadonlySet<string> = new Set([
  ...SOCKET_CLI_API_TOKEN_VARIABLES,
  'SOCKET_CLI_CONFIG',
])

function cacheResultToCResult(result: CoanaCacheResult): CResult<string> {
  if (result.exitCode === 0) {
    return { ok: true, data: result.stdout }
  }
  return {
    ok: false,
    message:
      result.exitCode === CACHE_NOT_WRITABLE_EXIT_CODE
        ? 'Cannot write to the Coana cache'
        : 'The Coana cache failed',
    cause:
      result.stderr || `${COANA_CACHE_FILENAME} exited with ${result.exitCode}`,
  }
}

/**
 * The user's `env` for Coana, without:
 * - the `npm_package_*` variables that npm, pnpm and yarn classic set for each
 *   leaf of the cwd's package.json. Coana doesn't read them, and in a large
 *   monorepo they can push argv and env past ARG_MAX, so that the spawn fails
 *   with E2BIG.
 * - the variables socket-cli reads the API token from, and SOCKET_CLI_CONFIG,
 *   which can carry one. Coana gets the token from socket-cli, and would pass
 *   them on to the tools it runs.
 *
 * The registry's `spawn` spreads `process.env` under the env it is given, so
 * they are set to `undefined`, which Node drops.
 */
function coanaUserEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const key of Object.keys(env)) {
    out[key] =
      key.toLowerCase().startsWith('npm_package_') ||
      TOKEN_VARIABLES.has(key.toUpperCase())
        ? undefined
        : env[key]
  }
  return out
}

/**
 * Build a CResult error from a thrown spawn error, preserving exit code,
 * signal, and stderr context.
 */
async function coanaSpawnErrorResult(
  e: unknown,
  coanaLabel: string,
  spawnedAtMs: number,
): Promise<CResult<string>> {
  const stderr = (e as any)?.stderr
  const stdout = (e as any)?.stdout
  const exitCode = (e as any)?.code
  const signal = (e as any)?.signal
  const details: string[] = []
  if (typeof exitCode === 'number') {
    details.push(`exit code ${exitCode}`)
  }
  if (typeof signal === 'string') {
    details.push(`signal ${signal}`)
  }
  const detailSuffix = details.length ? ` (${details.join(', ')})` : ''
  // Coana logs some failures, e.g. unresolved Gradle dependencies, to stdout.
  const output = stderr || stdout
  let message: string
  if (typeof exitCode === 'string') {
    message = `Failed to launch Coana${detailSuffix}: ${output || errorMessage(e)}`
  } else if (output) {
    message = `Coana command failed${detailSuffix}: ${output}`
  } else if (
    (typeof exitCode === 'number' && exitCode !== 0) ||
    typeof signal === 'string'
  ) {
    const logPath = await findCoanaLog(spawnedAtMs)
    message = [
      `${coanaLabel} stopped${detailSuffix}.`,
      "Check Coana's output for details.",
      `If the cause is still unclear, please report it to Socket${logPath ? ` and include Coana's log, ${logPath}` : ''}.`,
    ].join(' ')
  } else {
    message = `Failed to launch Coana: ${errorMessage(e)}`
  }
  return { ok: false, data: e, message }
}

/**
 * Stream `component`'s tarball from `url` into `destDir`, checking its size and
 * sha256 on the way. The tarball holds only regular files, so anything else is
 * dropped. A thrown error names `url`'s host.
 */
async function downloadComponent(
  url: URL,
  component: CoanaComponent,
  destDir: string,
): Promise<CoanaDownload> {
  try {
    return await receive()
  } catch (e) {
    throw new Error(`Downloading from ${url.host} failed: ${errorMessage(e)}`)
  }

  async function receive(): Promise<CoanaDownload> {
    const response = await apiFetch(url.href, {
      headers: { 'User-Agent': getCliUserAgent() },
      timeout: DOWNLOAD_IDLE_TIMEOUT_MS,
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      debugFn('error', `Coana CLI download failed with ${response.status}`)
      return { ok: false, status: response.status }
    }
    const hash = createHash('sha256')
    let received = 0
    const body = Readable.from(response.body)
    async function* receiveArchive(): AsyncGenerator<Uint8Array> {
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        received += chunk.length
        if (received > component.size) {
          throw new Error(
            `The Coana CLI tarball is larger than the expected ${component.size} bytes`,
          )
        }
        hash.update(chunk)
        yield chunk
      }
    }
    await extractTar({
      input: receiveArchive(),
      cwd: destDir,
      filter: (_path, entry) =>
        entry.type === 'Directory' || entry.type === 'File',
      // Run as root, tar would otherwise give the shared cache the archive's
      // owners.
      preserveOwner: false,
      strict: true,
    })
    const sha256 = hash.digest('hex')
    if (received !== component.size || sha256 !== component.sha256) {
      throw new Error(
        `The Coana CLI tarball does not match its checksum (expected ${component.size} bytes with sha256 ${component.sha256}, got ${received} bytes with sha256 ${sha256})`,
      )
    }
    return { ok: true }
  }
}

/**
 * The newest Coana log written since `sinceMs`, or undefined when there is
 * none to read.
 */
async function findCoanaLog(sinceMs: number): Promise<string | undefined> {
  const tmpDir = os.tmpdir()
  let names: string[]
  try {
    names = await fs.readdir(tmpDir)
  } catch {
    return undefined
  }
  const logPaths = names.flatMap(name => {
    const location = COANA_LOG_LOCATIONS.find(({ dirPrefix }) =>
      name.startsWith(dirPrefix),
    )
    return location ? [path.join(tmpDir, name, location.file)] : []
  })
  const stats = await Promise.all(
    logPaths.map(logPath => fs.stat(logPath).catch(() => undefined)),
  )
  let newest: string | undefined
  let newestMtimeMs = sinceMs - MTIME_CLOCK_SLACK_MS
  for (let i = 0; i < logPaths.length; i += 1) {
    const mtimeMs = stats[i]?.mtimeMs
    if (mtimeMs !== undefined && mtimeMs >= newestMtimeMs) {
      newest = logPaths[i]
      newestMtimeMs = mtimeMs
    }
  }
  return newest
}

type CoanaCliDir = { dir: string; version: string }

/**
 * The directory of the Coana CLI's `cli` component for `versionSpec`, an exact
 * version or a range, downloading it into the cache when the cache lacks it.
 * `env` reaches the cache script, which reads `XDG_CACHE_HOME` from it.
 */
async function getCoanaCliDir(
  versionSpec: string,
  org: CResult<string>,
  env: NodeJS.ProcessEnv,
  spinner: Spinner | undefined,
): Promise<CResult<CoanaCliDir>> {
  try {
    const exactVersion = semver.valid(versionSpec)
    if (exactVersion) {
      const cached = await lookup(exactVersion)
      if (cached) {
        return cached
      }
    }
    if (!org.ok) {
      // getDefaultOrgSlug puts some explanations in `data`.
      const detail =
        org.cause ?? (typeof org.data === 'string' ? org.data : undefined)
      return {
        ok: false,
        message: ERROR_UNABLE_RESOLVE_ORG,
        cause: `Downloading the Coana CLI ${versionSpec} needs one: ${org.message}${detail ? ` (${detail})` : ''}`,
      }
    }
    const orgSlug = org.data
    const request = (spec: string) => requestArtifacts(spec, orgSlug)
    const artifacts = await request(exactVersion ?? versionSpec)
    if (!artifacts.ok) {
      return artifacts
    }
    if (artifacts.data.version !== exactVersion) {
      const cached = await lookup(artifacts.data.version)
      if (cached) {
        return cached
      }
    }
    const downloadUrl = parseCoanaMirror(env['SOCKET_COANA_MIRROR_URL'])
    const downloading = `Downloading the Coana CLI ${artifacts.data.version}...`
    const spinning = spinner?.isSpinning ? spinner : undefined
    const previousText = spinning?.text
    if (spinning) {
      spinning.setText(downloading)
    } else {
      logger.info(downloading)
    }
    try {
      return withVersion(
        await installComponent(artifacts.data, request, downloadUrl, env),
        artifacts.data.version,
      )
    } finally {
      spinning?.setText(previousText)
    }
  } catch (e) {
    return {
      ok: false,
      message: `Failed to get the Coana CLI ${versionSpec}`,
      cause: errorMessage(e),
    }
  }

  /** The cached directory of exact `version` or a failure; `undefined` when the cache lacks it. */
  async function lookup(
    version: string,
  ): Promise<CResult<CoanaCliDir> | undefined> {
    const result = await runCoanaCache(['lookup', version, COMPONENT], env)
    return result.exitCode === NOT_CACHED_EXIT_CODE
      ? undefined
      : withVersion(cacheResultToCResult(result), version)
  }
}

async function installComponent(
  artifacts: CoanaArtifacts,
  request: (versionSpec: string) => Promise<CResult<CoanaArtifacts>>,
  downloadUrl: CoanaDownloadUrl,
  env: NodeJS.ProcessEnv,
): Promise<CResult<string>> {
  return await withTmpDir('socket-coana-cli-', async extractDir => {
    let current = artifacts
    let url = downloadUrl(current.cli.url)
    let download = await downloadComponent(url, current.cli, extractDir)
    // A 4xx means the signed URL expired or was otherwise refused.
    if (!download.ok && download.status >= 400 && download.status < 500) {
      // Pin the new request to the resolved version, which a range is not.
      const renewed = await request(current.version)
      if (!renewed.ok) {
        return renewed
      }
      current = renewed.data
      url = downloadUrl(current.cli.url)
      download = await downloadComponent(url, current.cli, extractDir)
    }
    if (!download.ok) {
      return {
        ok: false,
        message: `Failed to download the Coana CLI ${current.version}`,
        cause: `${url.host} responded with status ${download.status}.`,
      }
    }
    return cacheResultToCResult(
      await runCoanaCache(
        ['install', current.version, COMPONENT, current.cli.sha256, extractDir],
        env,
      ),
    )
  })
}

function parseCoanaArtifacts(value: unknown): CoanaArtifacts | undefined {
  const { components, version } = (value ?? {}) as {
    components?: unknown
    version?: unknown
  }
  const { sha256, size, url } = ((components as any)?.[COMPONENT] ?? {}) as {
    sha256?: unknown
    size?: unknown
    url?: unknown
  }
  const parsedUrl = typeof url === 'string' ? parseUrl(url) : null
  if (
    typeof version !== 'string' ||
    !semver.valid(version) ||
    typeof sha256 !== 'string' ||
    !SHA256_REGEXP.test(sha256) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    // apiFetch speaks only https.
    parsedUrl?.protocol !== 'https:'
  ) {
    return undefined
  }
  return { cli: { sha256, size, url: parsedUrl }, version }
}

/**
 * Where to download signed URLs from, given SOCKET_COANA_MIRROR_URL's value.
 * Throws when the value is invalid. "Downloading through a mirror" in
 * coana-package-manager's packages/cli/docs/gcs-releases.md specifies the rule,
 * which allows http too. apiFetch speaks only https.
 */
function parseCoanaMirror(value: string | undefined): CoanaDownloadUrl {
  if (!value) {
    return signedUrl => signedUrl
  }
  const mirrorUrl = parseUrl(value)
  // `search` and `hash` are empty for a bare `?` or `#`.
  if (mirrorUrl?.protocol !== 'https:' || /[?#]/.test(mirrorUrl.href)) {
    // The value may carry credentials.
    throw new InputError(
      'SOCKET_COANA_MIRROR_URL must be an https URL without a query or fragment.',
    )
  }
  const base = mirrorUrl.href.endsWith('/')
    ? mirrorUrl.href
    : `${mirrorUrl.href}/`
  return ({ href, origin, pathname }) => {
    // `href` is normalized, so `..` segments can't climb out of the bucket.
    if (!href.startsWith(COANA_BUCKET_URL)) {
      // The query holds the signature.
      throw new Error(
        `Socket provided the Coana CLI at ${origin}${pathname}, outside ${COANA_BUCKET_URL}, which SOCKET_COANA_MIRROR_URL mirrors.`,
      )
    }
    return new URL(base + href.slice(COANA_BUCKET_URL.length))
  }
}

async function requestArtifacts(
  versionSpec: string,
  orgSlug: string,
): Promise<CResult<CoanaArtifacts>> {
  const result = await sendApiRequest<unknown>(
    `orgs/${encodeURIComponent(orgSlug)}/coana-cli/artifacts`,
    {
      body: { components: [COMPONENT], version: versionSpec },
      method: 'POST',
    },
  )
  if (!result.ok) {
    return result
  }
  const artifacts = parseCoanaArtifacts(result.data)
  if (!artifacts) {
    debugDir('inspect', { body: result.data })
    return {
      ok: false,
      message: 'Socket API error',
      cause: `Unexpected response to a request for the Coana CLI ${versionSpec}`,
    }
  }
  return { ok: true, data: artifacts }
}

/**
 * Run the vendored cache script, which prints only a directory to stdout.
 * Throws only when Node itself cannot be spawned.
 */
async function runCoanaCache(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<CoanaCacheResult> {
  if (isSea()) {
    const result = await runEmbeddedJsTool('coana-cache', args, {
      env,
      stdio: 'pipe',
    })
    return {
      exitCode: result.code ?? 1,
      stderr: result.stderr?.trim() ?? '',
      stdout: result.stdout?.trim() ?? '',
    }
  }
  try {
    const result = await spawn(
      constants.execPath,
      [coanaCacheDistPath(constants.distPath), ...args],
      { env, stdio: 'pipe' },
    )
    return {
      exitCode: 0,
      stderr: String(result.stderr).trim(),
      stdout: String(result.stdout).trim(),
    }
  } catch (e) {
    const exitCode = (e as any)?.code
    if (typeof exitCode !== 'number') {
      throw e
    }
    return {
      exitCode,
      stderr: String((e as any)?.stderr ?? '').trim(),
      stdout: String((e as any)?.stdout ?? '').trim(),
    }
  }
}

function withVersion(
  dir: CResult<string>,
  version: string,
): CResult<CoanaCliDir> {
  return dir.ok ? { ok: true, data: { dir: dir.data, version } } : dir
}

/**
 * Run the Coana CLI, downloading it into the cache that Coana and the Socket
 * CLIs share when the cache lacks the version. Returns a CResult with Coana's
 * stdout.
 *
 * Coana runs in the user's environment, less what coanaUserEnv leaves out, plus
 * the variables socket-cli sets for it. Coana passes its environment on to the
 * build tools it runs, after removing the variables it reads.
 *
 * If SOCKET_CLI_COANA_LOCAL_PATH environment variable is set, uses the local
 * Coana CLI at that path instead.
 */
export async function spawnCoana(
  args: string[] | readonly string[],
  orgSlug?: string,
  options?: CoanaSpawnOptions | undefined,
): Promise<CResult<string>> {
  const {
    beforeSpawn,
    coanaVersion,
    cwd,
    env: spawnEnv,
    minimumVersion,
    repoName,
    spinner,
    stdio = 'inherit',
  } = {
    __proto__: null,
    ...options,
  } as CoanaSpawnOptions

  const localPath = process.env['SOCKET_CLI_COANA_LOCAL_PATH']
  const runningInSea = isSea()
  const requestedVersion = coanaVersion || COANA_CLI_VERSION
  const useEmbedded =
    runningInSea &&
    !localPath &&
    semver.valid(requestedVersion) === COANA_CLI_VERSION
  if (useEmbedded && !hasEmbeddedCoana()) {
    return {
      ok: false,
      message: 'This Socket CLI build is missing the Coana core.',
    }
  }
  let apiToken: string | undefined
  try {
    apiToken = await resolveDefaultApiToken()
  } catch (error) {
    return {
      ok: false,
      message: 'Socket authentication failed',
      cause: error instanceof Error ? error.message : String(error),
    }
  }
  const org: CResult<string> = orgSlug
    ? { ok: true, data: orgSlug }
    : await getDefaultOrgSlug()
  const socketCliVariables: Record<string, string | undefined> = {
    SOCKET_CALLER_USER_AGENT: getCliUserAgent(),
    SOCKET_CLI_API_BASE_URL: getDefaultApiBaseUrl(),
    SOCKET_CLI_API_PROXY: getDefaultProxyUrl(),
    SOCKET_CLI_API_TOKEN: apiToken,
    SOCKET_CLI_VERSION: constants.ENV.INLINED_SOCKET_CLI_VERSION,
    SOCKET_ORG_SLUG: org.ok ? org.data : undefined,
    // The default name would mix the cached configuration of unrelated
    // projects.
    SOCKET_REPO_NAME:
      repoName && repoName !== constants.SOCKET_DEFAULT_REPOSITORY
        ? repoName
        : undefined,
  }
  const userEnv = coanaUserEnv(process.env)
  const env = { ...userEnv }
  for (const { 0: name, 1: value } of Object.entries(socketCliVariables)) {
    // Unset ones leave the user's own, except SOCKET_CLI_API_TOKEN, which
    // coanaUserEnv removed: with no token from socket-cli, Coana gets none.
    if (value !== undefined) {
      env[name] = value
    }
  }
  for (const { 0: name, 1: value } of Object.entries(
    coanaUserEnv(spawnEnv ?? {}),
  )) {
    if (!TOKEN_VARIABLES.has(name.toUpperCase())) {
      env[name] = value
    }
  }

  let scriptPath = localPath
  let coana: ResolvedCoana = { atLeast: () => true }
  let coanaLabel = `The local Coana at ${localPath}`
  if (!scriptPath) {
    let version = COANA_CLI_VERSION
    if (!useEmbedded) {
      const coanaDir = await getCoanaCliDir(
        requestedVersion,
        org,
        userEnv,
        spinner,
      )
      if (!coanaDir.ok) {
        return coanaDir
      }
      version = coanaDir.data.version
      scriptPath = coanaCliWrapperPath(coanaDir.data.dir)
    }
    if (minimumVersion && semver.lt(version, minimumVersion)) {
      return {
        ok: false,
        message: `Coana ${version} is too old for this command`,
        cause: `It needs Coana ${minimumVersion} or newer. Pin that or a newer version with --reach-version or --fix-version, or leave the version unpinned.`,
      }
    }
    coanaLabel = `Coana ${version}`
    coana = { atLeast: minimum => semver.gte(version, minimum) }
  }
  await beforeSpawn?.(coana)

  let nodePath: string | undefined
  const spawnedAtMs = Date.now()
  try {
    if (!scriptPath) {
      const result = await withEmbeddedCoana((node, wrapper) =>
        spawn(node, [wrapper, ...args], { cwd, env, spinner, stdio }),
      )
      return { ok: true, data: String(result.stdout) }
    }
    // A local path may name a native binary.
    const isBinary = !scriptPath.endsWith('.js') && !scriptPath.endsWith('.mjs')
    const executable = isBinary
      ? scriptPath
      : runningInSea
        ? (nodePath = await getBundledTool('node'))
        : constants.execPath
    const spawnResult = await spawn(
      executable,
      isBinary ? args : [scriptPath, ...args],
      { cwd, env, spinner, stdio },
    )
    return { ok: true, data: String(spawnResult.stdout) }
  } catch (e) {
    return await coanaSpawnErrorResult(e, coanaLabel, spawnedAtMs)
  } finally {
    if (nodePath) {
      await cleanupBundledTool(nodePath)
    }
  }
}

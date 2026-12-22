/**
 * Socket JSON utilities for Socket CLI.
 * Manages .socket/socket.json configuration and scan metadata.
 *
 * Key Functions:
 * - loadDotSocketDirectory: Load .socket directory configuration
 * - saveSocketJson: Persist scan configuration to .socket/socket.json
 * - validateSocketJson: Validate socket.json structure
 *
 * File Structure:
 * - Contains scan metadata and configuration
 * - Stores scan IDs and repository information
 * - Tracks CLI version and scan timestamps
 *
 * Directory Management:
 * - Creates .socket directory as needed
 * - Handles nested directory structures
 * - Supports both read and write operations
 */

import {
  existsSync,
  promises as fs,
  constants as fsConstants,
  readFileSync,
} from 'node:fs'
import path from 'node:path'

import { debugDir, debugFn } from './debug.mts'
import { formatErrorWithDetail, isErrnoException } from './errors.mts'
import { findUp } from './fs.mts'
import { logger } from './logger.mts'
import { isRecord } from './objects.mts'
import { BUILD_TOOLS } from '../commands/manifest/scripts/build-tool.mts'
import { SOCKET_JSON, SOCKET_WEBSITE_URL } from '../constants.mts'

import type { BuildTool } from '../commands/manifest/scripts/build-tool.mts'
import type { CResult } from '../types.mts'
import type { BigIntStats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'

export const REACHABILITY_BUILDS = ['compile', 'none'] as const

// Controls whether reachability analysis builds the project first.
// Defaults to "none".
export type ReachabilityBuild = (typeof REACHABILITY_BUILDS)[number]

// Only reachability scans read these settings.
type ReachabilityValues = {
  build: ReachabilityBuild
  // JDK the analysis takes the program to run on, as written.
  javaHome: string
  // The .NET runtime a framework-dependent build's analysis starts on:
  // major.minor, or a full version as `RuntimeFrameworkVersion` takes one.
  runtimeVersion: string
}

export type ReachabilityField = keyof ReachabilityValues

export const REACHABILITY_FIELDS_BY_TOOL = {
  __proto__: null,
  dotnet: ['build', 'runtimeVersion'],
  gradle: ['build', 'javaHome'],
  maven: ['build', 'javaHome'],
  sbt: ['build', 'javaHome'],
} as const satisfies { __proto__: null } & Record<
  BuildTool,
  readonly ReachabilityField[]
>

// A null field clears its inherited value.
export type ReachabilityDefaults<Tool extends BuildTool = BuildTool> = {
  [F in (typeof REACHABILITY_FIELDS_BY_TOOL)[Tool][number]]?:
    | ReachabilityValues[F]
    | undefined
    | null
}

// The settings in effect for a build, which a reachability scan sends Coana.
export type ReachabilitySettings = {
  [F in ReachabilityField]?: ReachabilityValues[F] | undefined
}

export interface SocketJson {
  ' _____         _       _     ': string
  '|   __|___ ___| |_ ___| |_   ': string
  "|__   | . |  _| '_| -_|  _|  ": string
  '|_____|___|___|_,_|___|_|.dev': string
  version: number

  defaults?: {
    manifest?: {
      bazel?: {
        bazel?: string | undefined
        bazelFlags?: string | undefined
        bazelOutputBase?: string | undefined
        bazelRc?: string | undefined
        bin?: string | undefined
        disabled?: boolean | undefined
        out?: string | undefined
        perRepoTimeout?: number | undefined
        verbose?: boolean | undefined
      }
      // Keyed by the name of a build file in this file's directory: settings
      // of that build tool's section for that build alone.
      builds?: Record<string, SocketJsonBuildEntry> | undefined
      conda?: {
        disabled?: boolean | undefined
        infile?: string | undefined
        outfile?: string | undefined
        stdin?: boolean | undefined
        stdout?: boolean | undefined
        target?: string | undefined
        verbose?: boolean | undefined
      }
      dotnet?: {
        // Root-only: gates auto-detection for socket manifest auto/dotnet.
        // Cascaded (any level): also skips that build root in
        // dynamic-sbom-inference specifically.
        disabled?: boolean | undefined
        // A field set to null explicitly clears an inherited cascade value.
        bin?: string | undefined | null
        // Arguments for `dotnet restore`; MSBuild properties among them also
        // apply to project evaluation.
        dotnetOpts?: string | undefined | null
        // Target framework globs.
        excludeConfigs?: string | undefined | null
        includeConfigs?: string | undefined | null
        ignoreUnresolved?: boolean | undefined
        reachability?: ReachabilityDefaults<'dotnet'> | undefined
        skipTooling?: boolean | undefined
        verbose?: boolean | undefined
      }
      gradle?: {
        // Root-only: gates auto-detection for socket manifest auto/gradle.
        // Cascaded (any level): also skips that build root in
        // dynamic-sbom-inference specifically.
        disabled?: boolean | undefined
        // A field set to null explicitly clears an inherited cascade value
        // (widens back to the tool default) instead of restating it.
        bin?: string | undefined | null
        excludeConfigs?: string | undefined | null
        includeConfigs?: string | undefined | null
        facts?: boolean | undefined
        gradleOpts?: string | undefined | null
        ignoreUnresolved?: boolean | undefined
        // JDK path; sets JAVA_HOME for this ecosystem's build tool. Supports
        // $VAR/${VAR} expansion against the CLI's own environment.
        javaHome?: string | undefined | null
        reachability?: ReachabilityDefaults<'gradle'> | undefined
        skipTooling?: boolean | undefined
        verbose?: boolean | undefined
      }
      maven?: {
        // Root-only: gates auto-detection for socket manifest auto/maven.
        // Cascaded (any level): also skips that build root in
        // dynamic-sbom-inference specifically.
        disabled?: boolean | undefined
        bin?: string | undefined | null
        excludeConfigs?: string | undefined | null
        includeConfigs?: string | undefined | null
        ignoreUnresolved?: boolean | undefined
        // JDK path; sets JAVA_HOME for this ecosystem's build tool. Supports
        // $VAR/${VAR} expansion against the CLI's own environment.
        javaHome?: string | undefined | null
        mavenOpts?: string | undefined | null
        reachability?: ReachabilityDefaults<'maven'> | undefined
        skipTooling?: boolean | undefined
        verbose?: boolean | undefined
      }
      sbt?: {
        // Root-only: gates auto-detection for socket manifest auto/scala.
        // Cascaded (any level): also skips that build root in
        // dynamic-sbom-inference specifically.
        disabled?: boolean | undefined
        infile?: string | undefined | null
        stdin?: boolean | undefined
        bin?: string | undefined | null
        excludeConfigs?: string | undefined | null
        includeConfigs?: string | undefined | null
        facts?: boolean | undefined
        ignoreUnresolved?: boolean | undefined
        // JDK path; sets JAVA_HOME for this ecosystem's build tool. Supports
        // $VAR/${VAR} expansion against the CLI's own environment.
        javaHome?: string | undefined | null
        outfile?: string | undefined | null
        reachability?: ReachabilityDefaults<'sbt'> | undefined
        sbtOpts?: string | undefined | null
        skipTooling?: boolean | undefined
        stdout?: boolean | undefined
        verbose?: boolean | undefined
      }
    }
    ci?: {
      reach?: boolean
      strictBlocking?: boolean
      subPath?: string[]
      workspaceName?: string
    }
    scan?: {
      create?: {
        autoManifest?: boolean | undefined
        repo?: string | undefined
        report?: boolean | undefined
        branch?: string | undefined
        workspace?: string | undefined
      }
      github?: {
        all?: boolean | undefined
        githubApiUrl?: string | undefined
        orgGithub?: string | undefined
        repos?: string | undefined
      }
    }
  }
}

export type ManifestDefaults<
  K extends keyof NonNullable<NonNullable<SocketJson['defaults']>['manifest']>,
> = NonNullable<NonNullable<NonNullable<SocketJson['defaults']>['manifest']>[K]>

export type SocketJsonBuildEntry = {
  disabled?: boolean | undefined
  [field: string]: unknown
}

export type SocketJsonInDir = { dir: string; sockJson: SocketJson }

export function readOrDefaultSocketJson(cwd: string): SocketJson {
  return readSocketJsonSync(cwd, true).data
}

export async function findSocketJsonUp(
  cwd: string,
): Promise<string | undefined> {
  return await findUp(SOCKET_JSON, { onlyFiles: true, cwd })
}

export async function readOrDefaultSocketJsonUp(
  cwd: string,
): Promise<SocketJson> {
  const socketJsonPath = await findSocketJsonUp(cwd)
  if (socketJsonPath) {
    const socketJsonDir = path.dirname(socketJsonPath)
    return readSocketJsonSync(socketJsonDir, true).data
  }
  return getDefaultSocketJson()
}

// A build tool's section merges field by field, and so does each of its
// object-valued fields (`reachability`).
export function mergeBuildToolDefaults<T extends Record<string, unknown>>(
  base: T | undefined,
  override: T,
): T {
  const merged: Record<string, unknown> = { ...base, ...override }
  for (const { 0: key, 1: value } of Object.entries(override)) {
    const inherited = base?.[key]
    if (isRecord(inherited) && isRecord(value)) {
      merged[key] = { ...inherited, ...value }
    }
  }
  return merged as T
}

// Merges `defaults.manifest.<ecosystem>` per ecosystem: fields set in
// `override` win, others fall through to `base`. Only this section cascades;
// everything else in `defaults` comes from `base` only.
function mergeManifestDefaults(
  base: SocketJson,
  override: SocketJson,
): SocketJson {
  const overrideManifest = override.defaults?.manifest
  if (!overrideManifest) {
    return base
  }
  const baseManifest = base.defaults?.manifest
  const mergedManifest: NonNullable<
    NonNullable<SocketJson['defaults']>['manifest']
  > = { ...baseManifest }
  if (overrideManifest.bazel) {
    mergedManifest.bazel = { ...baseManifest?.bazel, ...overrideManifest.bazel }
  }
  if (overrideManifest.conda) {
    mergedManifest.conda = { ...baseManifest?.conda, ...overrideManifest.conda }
  }
  for (const tool of BUILD_TOOLS) {
    if (overrideManifest[tool]) {
      Object.assign(mergedManifest, {
        [tool]: mergeBuildToolDefaults(
          baseManifest?.[tool],
          overrideManifest[tool],
        ),
      })
    }
  }
  return {
    ...base,
    defaults: { ...base.defaults, manifest: mergedManifest },
  }
}

// Merges `defaults.manifest.*` of `chain`, the nearest winning field by field.
export function mergeSocketJsonChain(
  chain: readonly SocketJsonInDir[],
): SocketJson {
  return chain.reduce(
    (merged, { sockJson }) => mergeManifestDefaults(merged, sockJson),
    getDefaultSocketJson(),
  )
}

// Read ancestor configs farthest first, including the optional scan root.
export function readSocketJsonChain(
  dir: string,
  root?: string,
): SocketJsonInDir[] {
  const stop = root && path.resolve(root)
  const chain: SocketJsonInDir[] = []
  let current = path.resolve(dir)
  for (;;) {
    if (existsSync(path.join(current, SOCKET_JSON))) {
      chain.unshift({
        dir: current,
        sockJson: readSocketJsonSync(current, true).data,
      })
    }
    const parent = path.dirname(current)
    if (current === stop || parent === current) {
      return chain
    }
    current = parent
  }
}

export function getDefaultSocketJson(): SocketJson {
  return {
    ' _____         _       _     ': `Local config file for Socket CLI tool ( ${SOCKET_WEBSITE_URL}/npm/package/${SOCKET_JSON.replace('.json', '')} ), to work with ${SOCKET_WEBSITE_URL}`,
    '|   __|___ ___| |_ ___| |_   ':
      '     The config in this file is used to set as defaults for flags or command args when using the CLI',
    "|__   | . |  _| '_| -_|  _|  ":
      '     in this dir, often a repo root. You can choose commit or .ignore this file, both works.',
    '|_____|___|___|_,_|___|_|.dev': `Warning: This file may be overwritten without warning by \`${SOCKET_JSON.replace('.json', '')} manifest setup\` or other commands`,
    version: 1,
  }
}

export async function readSocketJson(
  cwd: string,
  defaultOnError = false,
): Promise<CResult<SocketJson>> {
  const sockJsonPath = path.join(cwd, SOCKET_JSON)
  if (!existsSync(sockJsonPath)) {
    debugFn('notice', `miss: ${SOCKET_JSON} not found at ${cwd}`)
    return { ok: true, data: getDefaultSocketJson() }
  }

  let json = null
  try {
    json = await fs.readFile(sockJsonPath, 'utf8')
  } catch (e) {
    if (defaultOnError) {
      logger.warn(`Failed to read ${SOCKET_JSON}, using default`)
      debugFn('warn', `Failed to read ${SOCKET_JSON}`)
      debugDir('warn', e)
      return { ok: true, data: getDefaultSocketJson() }
    }
    const cause = formatErrorWithDetail(
      `An error occurred while trying to read ${SOCKET_JSON}`,
      e,
    )
    debugFn('error', `Failed to read ${SOCKET_JSON}`)
    debugDir('error', e)
    return {
      ok: false,
      message: `Failed to read ${SOCKET_JSON}`,
      cause,
    }
  }

  let obj
  try {
    obj = JSON.parse(json)
  } catch (e) {
    debugFn('error', `Failed to parse ${SOCKET_JSON} as JSON`)
    debugDir('inspect', { json })
    debugDir('error', e)
    if (defaultOnError) {
      logger.warn(`Failed to parse ${SOCKET_JSON}, using default`)
      return { ok: true, data: getDefaultSocketJson() }
    }
    return {
      ok: false,
      message: `Failed to parse ${SOCKET_JSON}`,
      cause: `${SOCKET_JSON} does not contain valid JSON, please verify`,
    }
  }

  if (!obj) {
    logger.warn('Warning: file contents was empty, using default')
    return { ok: true, data: getDefaultSocketJson() }
  }

  // Do we really care to validate? All properties are optional so code will have
  // to check every step of the way regardless. Who cares about validation here...?
  return { ok: true, data: obj }
}

export function readSocketJsonSync(
  cwd: string,
  defaultOnError: true,
): Extract<CResult<SocketJson>, { ok: true }>
export function readSocketJsonSync(
  cwd: string,
  defaultOnError?: boolean,
): CResult<SocketJson>
export function readSocketJsonSync(
  cwd: string,
  defaultOnError = false,
): CResult<SocketJson> {
  const sockJsonPath = path.join(cwd, SOCKET_JSON)
  if (!existsSync(sockJsonPath)) {
    debugFn('notice', `miss: ${SOCKET_JSON} not found at ${cwd}`)
    return { ok: true, data: getDefaultSocketJson() }
  }
  let jsonContent = null
  try {
    jsonContent = readFileSync(sockJsonPath, 'utf8')
  } catch (e) {
    if (defaultOnError) {
      logger.warn(`Failed to read ${SOCKET_JSON}, using default`)
      debugFn('warn', `Failed to read ${SOCKET_JSON} sync`)
      debugDir('warn', e)
      return { ok: true, data: getDefaultSocketJson() }
    }
    const cause = formatErrorWithDetail(
      `An error occurred while trying to read ${SOCKET_JSON}`,
      e,
    )
    debugFn('error', `Failed to read ${SOCKET_JSON} sync`)
    debugDir('error', e)
    return {
      ok: false,
      message: `Failed to read ${SOCKET_JSON}`,
      cause,
    }
  }

  let jsonObj
  try {
    jsonObj = JSON.parse(jsonContent)
  } catch (e) {
    debugFn('error', `Failed to parse ${SOCKET_JSON} as JSON (sync)`)
    debugDir('inspect', { jsonContent })
    debugDir('error', e)
    if (defaultOnError) {
      logger.warn(`Failed to parse ${SOCKET_JSON}, using default`)
      return { ok: true, data: getDefaultSocketJson() }
    }
    return {
      ok: false,
      message: `Failed to parse ${SOCKET_JSON}`,
      cause: `${SOCKET_JSON} does not contain valid JSON, please verify`,
    }
  }

  if (!jsonObj) {
    logger.warn('Warning: file contents was empty, using default')
    return { ok: true, data: getDefaultSocketJson() }
  }

  // TODO: Do we need to validate? All properties are optional so code will have
  // to check every step of the way regardless.
  return { ok: true, data: jsonObj }
}

export async function writeSocketJson(
  cwd: string,
  sockJson: SocketJson,
): Promise<CResult<undefined>> {
  let jsonContent = ''
  try {
    jsonContent = JSON.stringify(sockJson, null, 2)
  } catch (e) {
    debugFn('error', `Failed to serialize ${SOCKET_JSON} to JSON`)
    debugDir('inspect', { sockJson })
    debugDir('error', e)
    return {
      ok: false,
      message: 'Failed to serialize to JSON',
      cause: `There was an unexpected problem converting the ${SOCKET_JSON} object to a JSON string. Unable to store it.`,
    }
  }

  const filepath = path.join(cwd, SOCKET_JSON)
  const symlinkRefusal: CResult<undefined> = {
    ok: false,
    message: `Refusing to write ${SOCKET_JSON}`,
    cause: `${filepath} is a symbolic link. Replace it with a regular file to save the config.`,
  }
  let existing: BigIntStats
  try {
    existing = await fs.lstat(filepath, { bigint: true })
  } catch (error) {
    if (!isErrnoException(error) || error.code !== 'ENOENT') {
      throw error
    }
    await fs.writeFile(filepath, `${jsonContent}\n`, { flag: 'wx' })
    return { ok: true, data: undefined }
  }
  if (existing.isSymbolicLink()) {
    return symlinkRefusal
  }
  const fileChanged: CResult<undefined> = {
    ok: false,
    message: `Refusing to write ${SOCKET_JSON}`,
    cause: `Use a regular file with no other links at ${filepath}.`,
  }
  if (!existing.isFile() || existing.nlink !== 1n) {
    return fileChanged
  }
  let handle: FileHandle
  try {
    // Check the opened file before truncating. Windows lacks O_NOFOLLOW.
    const { O_NOFOLLOW, O_NONBLOCK, O_WRONLY } = fsConstants
    handle = await fs.open(
      filepath,
      O_WRONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0),
    )
  } catch (error) {
    if (isErrnoException(error) && error.code === 'ELOOP') {
      return symlinkRefusal
    }
    throw error
  }
  try {
    const opened = await handle.stat({ bigint: true })
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.dev !== existing.dev ||
      opened.ino !== existing.ino
    ) {
      return fileChanged
    }
    await handle.truncate()
    await handle.writeFile(`${jsonContent}\n`, 'utf8')
  } finally {
    await handle.close()
  }

  return { ok: true, data: undefined }
}

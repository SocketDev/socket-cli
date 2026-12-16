/**
 * Coana integration utilities for Socket CLI.
 * Manages reachability analysis via Coana tech CLI.
 *
 * Key Functions:
 * - compressSocketFactsForUpload: Brotli-compress any .socket.facts.json
 *   entries in scanPaths just before upload, returning swapped paths plus a
 *   cleanup callback. Coana keeps writing plain JSON; the on-the-wire form
 *   to depscan is brotli (api-v0 decodes at the multipart boundary).
 * - extractReachabilityErrors: Extract per-component reachability errors
 * - extractTier1ReachabilityScanId: Extract scan ID from socket facts file
 * - getFullWorkspacePath: Label a build-root/workspace pair the way Coana does
 * - snapshotSocketFacts: Copy aside the socket facts files Coana overwrites
 *   in place, so a failed analysis can be rolled back
 *
 * Integration:
 * - Works with @coana-tech/cli for reachability analysis
 * - Processes socket facts JSON files
 * - Extracts full application reachability scan identifiers
 */

import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createBrotliCompress } from 'node:zlib'

import { debugDir, debugFn } from './debug.mts'
import { readJsonSync } from './fs.mts'
import constants from '../constants.mts'

import type { PURL_Type } from './ecosystem.mts'

export type FactsOnlyTypes = readonly [PURL_Type, ...PURL_Type[]]

const { DOT_SOCKET_DOT_FACTS_JSON } = constants

export const DISABLE_DEPENDENCY_DOWNLOADS_FLAG =
  '--disable-dependency-downloads'

export type CompressedScanPaths = {
  paths: string[]
  cleanup: () => Promise<void>
}

/**
 * For each `.socket.facts.json` in `scanPaths`, stream-brotli-compress a
 * sibling `.socket.facts.json.br` next to the original file and swap its
 * path in. Other paths pass through unchanged. Missing files also pass
 * through unchanged (the upload will fail downstream with the same error
 * it would have).
 *
 * Streaming + worker-thread compression keeps the event loop responsive:
 * default brotli quality (11) on a 60+MB facts file takes multiple seconds
 * of CPU, which would otherwise freeze the spinner / signal handlers /
 * any concurrent work.
 *
 * The `.br` lives next to the source rather than under the OS temp dir
 * because depscan's multipart ingest (`addStreamEntry`) rejects entries
 * whose names contain `..` traversal segments. The SDK computes the
 * multipart entry name via `path.relative(cwd, brPath)`, so an OS-tmpdir
 * temp path turns into `../../../var/folders/...` and gets dropped as
 * `unmatchedFiles`. Sibling-write keeps the relative path inside cwd, and
 * keeps the directory shape symmetric with the plain `.socket.facts.json`
 * upload (depscan strips only the `.br` suffix at ingest, so
 * `<dir>/.socket.facts.json.br` and `<dir>/.socket.facts.json` resolve to
 * the same storage path).
 *
 * Concurrent scans against the same source directory are already racy on
 * `.socket.facts.json` itself (coana writes to a single path), so the
 * sibling `.br` doesn't introduce a new race.
 *
 * Caller MUST `await cleanup()` (typically in a `finally` block) once the
 * upload completes — successful or not — to remove the sibling files.
 */
export async function compressSocketFactsForUpload(
  scanPaths: string[],
): Promise<CompressedScanPaths> {
  const brPaths: string[] = []
  const cleanup = async () => {
    const targets = brPaths.splice(0)
    // `recursive: true` defends against the (defensive) case where a sibling
    // path was somehow created as a directory — `rm` would otherwise throw
    // on the first such entry and skip the rest. `force: true` no-ops on
    // missing paths so the function stays idempotent.
    await Promise.all(targets.map(t => rm(t, { recursive: true, force: true })))
  }
  // Use `allSettled` (not `all`) so a failure in one entry doesn't leak the
  // others' in-flight pipelines past our `catch`. If we used `all`, the
  // first rejection would bubble out while sibling pipelines were still
  // writing bytes — `cleanup()` would race with those writes and could
  // remove a `.br` only to have it re-created after we returned.
  const results = await Promise.allSettled(
    scanPaths.map(async p => {
      // depscan decodes only the bare `.socket.facts.json.br`; a named facts
      // file is uploaded as plain JSON.
      if (path.basename(p) !== DOT_SOCKET_DOT_FACTS_JSON) {
        return p
      }
      if (!existsSync(p)) {
        return p
      }
      const brPath = `${p}.br`
      // Track the sibling path BEFORE the pipeline starts so a
      // partially-written `.br` is removed even if the pipeline rejects.
      // `rm({ force: true })` no-ops on missing files, so tracking before
      // creation is safe.
      brPaths.push(brPath)
      await pipeline(
        createReadStream(p),
        createBrotliCompress(),
        createWriteStream(brPath),
      )
      return brPath
    }),
  )
  const failure = results.find(
    (r): r is PromiseRejectedResult => r.status === 'rejected',
  )
  if (failure) {
    // All pipelines have settled, so cleanup() can safely remove every
    // `.br` we tracked (succeeded or partial) without racing live writes.
    await cleanup()
    throw failure.reason
  }
  const paths = results.map(r => (r as PromiseFulfilledResult<string>).value)
  return { paths, cleanup }
}

// `.socket.facts.json` or a named `<entry>.socket.facts.json`, matching
// depscan's case-insensitive `*.socket.facts.json`.
export function isSocketFactsFile(filepath: string): boolean {
  return path
    .basename(filepath)
    .toLowerCase()
    .endsWith(DOT_SOCKET_DOT_FACTS_JSON)
}

// A Coana reachability report, never input to a new analysis: the bare
// `.socket.facts.json` (Coana's default name; producers name theirs after the
// build) or the path this run tells Coana to write to.
export function isReachabilityReportPath(
  filepath: string,
  options: { cwd: string; outputPath: string },
): boolean {
  const { cwd, outputPath } = { __proto__: null, ...options } as {
    cwd: string
    outputPath: string
  }
  return (
    path.basename(filepath).toLowerCase() === DOT_SOCKET_DOT_FACTS_JSON ||
    path.resolve(cwd, filepath) === path.resolve(cwd, outputPath)
  )
}

export type ReachabilityError = {
  advisoryId: string
  componentName: string
  componentVersion: string
  subprojectPath: string
  workspacePath: string
}

export function extractReachabilityErrors(
  socketFactsFile: string,
): ReachabilityError[] {
  const json = readJsonSync(socketFactsFile, { throws: false }) as
    | {
        components?: Array<{
          name?: string
          reachability?: Array<{
            ghsa_id?: string
            svd_id?: string
            reachability?: Array<{
              subprojectPath?: string
              type?: string
              workspacePath?: string
            }>
          }>
          version?: string
        }>
      }
    | null
    | undefined
  if (!json || !Array.isArray(json.components)) {
    return []
  }
  const errors: ReachabilityError[] = []
  for (const component of json.components) {
    if (!Array.isArray(component.reachability)) {
      continue
    }
    for (const advisoryEntry of component.reachability) {
      if (!Array.isArray(advisoryEntry.reachability)) {
        continue
      }
      for (const entry of advisoryEntry.reachability) {
        if (entry.type === 'error') {
          errors.push({
            // Coana writes an empty ghsa_id for vulnerabilities without a GHSA.
            advisoryId: String(
              advisoryEntry.ghsa_id || advisoryEntry.svd_id || '',
            ),
            componentName: String(component.name ?? ''),
            componentVersion: String(component.version ?? ''),
            subprojectPath: String(entry.subprojectPath ?? ''),
            workspacePath: String(entry.workspacePath ?? ''),
          })
        }
      }
    }
  }
  return errors
}

export function extractTier1ReachabilityScanId(
  socketFactsFile: string,
): string | undefined {
  const json = readJsonSync(socketFactsFile, { throws: false })
  const tier1ReachabilityScanId = String(
    json?.['tier1ReachabilityScanId'] ?? '',
  ).trim()
  return tier1ReachabilityScanId.length > 0
    ? tier1ReachabilityScanId
    : undefined
}

// Label a reachability location the way Coana's own `getFullWorkspacePath`
// does. Since @coana-tech/cli v15.10.8 `subprojectPath` names the build root
// and `workspacePath` the workspace within it, so a single-root repo reports
// `.` as its subproject and must be labelled by its workspace alone.
export function getFullWorkspacePath(
  subprojectPath: string,
  workspacePath: string,
): string {
  const subproject =
    subprojectPath && subprojectPath !== '.' ? subprojectPath : ''
  const workspace = workspacePath && workspacePath !== '.' ? workspacePath : ''
  if (subproject && workspace) {
    return `${subproject}/${workspace}`
  }
  return subproject || workspace || '.'
}

export type SnapshotSocketFactsOptions = {
  cwd: string
  outputPath: string
  tmpDir: string
}

export type SocketFactsSnapshot = {
  restore: () => Promise<void>
}

// Coana overwrites `.socket.facts.json` in place, so an analysis that fails
// part way leaves partial output where the scan's inputs used to be.
export async function snapshotSocketFacts(
  scanPaths: string[],
  options: SnapshotSocketFactsOptions,
): Promise<SocketFactsSnapshot> {
  const { cwd, outputPath, tmpDir } = {
    __proto__: null,
    ...options,
  } as SnapshotSocketFactsOptions

  const sources = new Set(
    scanPaths
      .filter(p => path.basename(p) === DOT_SOCKET_DOT_FACTS_JSON)
      .map(p => path.resolve(cwd, p)),
  )
  sources.add(path.resolve(cwd, outputPath))

  const snapshotDir = path.join(tmpDir, 'socket-facts-snapshot')
  await mkdir(snapshotDir, { recursive: true })

  const captured: Array<{ backup: string; source: string }> = []
  const created: string[] = []
  await Promise.all(
    Array.from(sources, async (source, index) => {
      if (!existsSync(source)) {
        created.push(source)
        return
      }
      const backup = path.join(snapshotDir, `${index}.json`)
      try {
        await copyFile(source, backup)
        captured.push({ backup, source })
      } catch (e) {
        // A path we cannot copy is left out of both lists so restore() leaves
        // it untouched rather than deleting a file it never captured.
        debugFn('warn', `[socket-facts] snapshot failed: ${source}`)
        debugDir('error', e)
      }
    }),
  )

  return {
    async restore() {
      await Promise.all([
        ...captured.map(async ({ backup, source }) => {
          try {
            await copyFile(backup, source)
          } catch (e) {
            debugFn('warn', `[socket-facts] restore failed: ${source}`)
            debugDir('error', e)
          }
        }),
        ...created.map(source => rm(source, { force: true }).catch(() => {})),
      ])
    },
  }
}

export function isFactsOnlyTypes(
  types: readonly PURL_Type[],
): types is FactsOnlyTypes {
  return !!types.length
}

export function useOnlySocketFactsArtifactsFlags(
  types: FactsOnlyTypes,
): string[] {
  return ['--use-only-socket-facts-artifacts', [...types].sort().join(',')]
}

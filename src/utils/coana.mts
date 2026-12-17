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

import { createReadStream, existsSync } from 'node:fs'
import { copyFile, mkdir, open, rm } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createBrotliCompress } from 'node:zlib'

import { debugDir, debugFn } from './debug.mts'
import { isErrnoException } from './errors.mts'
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
 * Compress bare facts files while preserving the SDK's relative upload names.
 * Claim each output exclusively so concurrent runs or existing sidecars can
 * keep their files. Those inputs are uploaded as plain JSON.
 */
export async function compressSocketFactsForUpload(
  scanPaths: string[],
  cwd = process.cwd(),
): Promise<CompressedScanPaths> {
  const ownedPaths: string[] = []
  const cleanup = async () => {
    await Promise.all(
      ownedPaths.splice(0).map(file => rm(file, { force: true })),
    )
  }
  // Let all streams settle before deleting anything they may still be writing.
  const results = await Promise.allSettled(
    scanPaths.map(async p => {
      // depscan decodes only the bare .socket.facts.json.br filename.
      if (path.basename(p) !== DOT_SOCKET_DOT_FACTS_JSON) {
        return p
      }
      const source = path.resolve(cwd, p)
      if (!existsSync(source)) {
        return p
      }
      const target = `${source}.br`
      let output
      try {
        output = await open(target, 'wx', 0o600)
      } catch (error) {
        if (
          isErrnoException(error) &&
          (error.code === 'EEXIST' || error.code === 'EISDIR')
        ) {
          return p
        }
        throw error
      }
      ownedPaths.push(target)
      await pipeline(
        createReadStream(source),
        createBrotliCompress(),
        output.createWriteStream(),
      )
      return `${p}.br`
    }),
  )
  const failure = results.find(
    (r): r is PromiseRejectedResult => r.status === 'rejected',
  )
  if (failure) {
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
  componentName: string
  componentVersion: string
  ghsaId: string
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
    for (const ghsaEntry of component.reachability) {
      if (!Array.isArray(ghsaEntry.reachability)) {
        continue
      }
      for (const entry of ghsaEntry.reachability) {
        if (entry.type === 'error') {
          errors.push({
            componentName: String(component.name ?? ''),
            componentVersion: String(component.version ?? ''),
            ghsaId: String(ghsaEntry.ghsa_id ?? ''),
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

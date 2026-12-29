import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { SEA_OVERRIDE_INDEX } from '../../../sea/paths/overrides.mts'
import { getErrorMessageOr } from '../../../utils/errors.mts'
import { logger } from '../../../utils/logger.mts'

import type { EmbeddedOverride } from '../../../sea/paths/overrides.mts'
import type { OptimizationChange } from '../optimization-transaction.mts'

export const VENDOR_DIR = '.socket/vendor/optimize'
export function vendorPath(pkg: EmbeddedOverride) {
  return `${VENDOR_DIR}/${pkg.file}`
}

export async function readCatalog(resources: string) {
  const index: EmbeddedOverride[] = JSON.parse(
    await fs.readFile(path.join(resources, SEA_OVERRIDE_INDEX), 'utf8'),
  )
  return new Map(index.map(pkg => [pkg.name, pkg]))
}

export type ProductionGraph = {
  versions: ReadonlySet<string>
  archives: ReadonlySet<string>
}

export function selection(
  catalog: Map<string, EmbeddedOverride>,
  production?: ProductionGraph,
) {
  const selected = new Set<EmbeddedOverride>()
  const changes: OptimizationChange[] = []
  const added = new Set<string>()
  const updated = new Set<string>()
  function select(
    pkg: EmbeddedOverride,
    file: string,
    field: string,
    selector: string,
    before: string | undefined,
    after: string,
    integrity?: string,
  ) {
    selected.add(pkg)
    if (before === after) {
      if (integrity === undefined || integrity === pkg.integrity) {
        return
      }
      changes.push({
        path: file,
        field: 'integrity',
        selector,
        before: integrity,
        after: pkg.integrity,
        reason: 'Match the built-in archive',
      })
    } else {
      changes.push({
        path: file,
        field,
        selector,
        before,
        after,
        reason: `Use the built-in ${pkg.name} replacement v${pkg.version}`,
      })
    }
    if (before?.includes(VENDOR_DIR)) {
      if (!added.has(pkg.name)) {
        updated.add(pkg.name)
      }
    } else {
      added.add(pkg.name)
      updated.delete(pkg.name)
    }
  }
  return { catalog, changes, selected, select, added, updated, production }
}

export type Selection = ReturnType<typeof selection>

export async function regularFile(file: string) {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (stat && !stat.isFile()) {
    throw new Error(`Expected a regular file at ${file}`)
  }
  return Boolean(stat)
}

// Check each component before descending. A project must not redirect writes
// through a .socket symlink or an existing archive link.
export async function vendorDirectory(root: string, create: boolean) {
  let dir = root
  for (const part of VENDOR_DIR.split('/')) {
    dir = path.join(dir, part)
    // eslint-disable-next-line no-await-in-loop -- Check the parent before reading the next path.
    const stat = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return undefined
      }
      throw error
    })
    if (stat && !stat.isDirectory()) {
      throw new Error(`Expected a directory at ${dir}`)
    }
    if (!stat) {
      if (!create) {
        return
      }
      // eslint-disable-next-line no-await-in-loop -- Create one checked component at a time.
      await fs.mkdir(dir)
    }
  }
  return dir
}

export async function planArchives(
  root: string,
  resources: string,
  selection: Selection,
) {
  const archives = new Map<string, Buffer>()
  if (!selection.selected.size) {
    return archives
  }
  const directory = await vendorDirectory(root, false)
  await Promise.all(
    [...selection.selected].map(async pkg => {
      if (!/^[a-z0-9._-]+\.tgz$/u.test(pkg.file)) {
        throw new Error('Invalid built-in archive name.')
      }
      const filename = path.join(root, vendorPath(pkg))
      const exists = Boolean(directory) && (await regularFile(filename))
      const bytes = await fs.readFile(
        exists ? filename : path.join(resources, pkg.file),
      )
      if (
        `sha512-${createHash('sha512').update(bytes).digest('base64')}` !==
        pkg.integrity
      ) {
        throw new Error(
          `Hash mismatch for ${pkg.file}. Check the file before you retry.`,
        )
      }
      if (!exists) {
        archives.set(filename, bytes)
        if (!selection.added.has(pkg.name)) {
          selection.updated.add(pkg.name)
        }
        selection.changes.push({
          path: vendorPath(pkg),
          field: 'archive',
          selector: pkg.name,
          after: pkg.version,
          reason: 'Commit this file with the lockfile',
        })
      }
    }),
  )
  return archives
}

// Stage all archives on the destination filesystem. Each link publishes one
// complete archive without replacing a file that appeared after planning.
export async function publishArchives(
  root: string,
  archives: ReadonlyMap<string, Buffer>,
  written: Map<string, Buffer>,
): Promise<void> {
  if (!archives.size) {
    return
  }
  const directory = (await vendorDirectory(root, true))!
  const stage = await fs.mkdtemp(path.join(directory, '.socket-artifact-'))
  try {
    const entries = [...archives]
    const batchSize = 8
    for (let start = 0; start < entries.length; start += batchSize) {
      // Wait for every write in the batch before either continuing or rolling back.
      // eslint-disable-next-line no-await-in-loop -- Bound in-flight writes and finish them before rollback.
      const results = await Promise.allSettled(
        entries
          .slice(start, start + batchSize)
          .map(async ([filename, bytes]) => {
            const staged = path.join(stage, path.basename(filename))
            await fs.writeFile(staged, bytes, { flag: 'wx' })
            await fs.link(staged, filename)
            written.set(filename, bytes)
            // Retry any failed cleanup when removing the staging folder.
            await fs.unlink(staged).catch(() => {})
          }),
      )
      for (const result of results) {
        if (result.status === 'rejected') {
          throw result.reason
        }
      }
    }
  } finally {
    try {
      await fs
        .rmdir(stage)
        .catch(() =>
          fs.rm(stage, { force: true, maxRetries: 3, recursive: true }),
        )
    } catch (error) {
      logger.warn(
        `Could not remove ${stage}. ${getErrorMessageOr(error, 'Remove this temporary directory.')}`,
      )
    }
  }
}

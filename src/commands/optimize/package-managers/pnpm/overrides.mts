import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { isMap, isScalar, parseDocument } from 'yaml'

import { OVERRIDES, PNPM_WORKSPACE_YAML } from '../../../../constants.mts'
import { findUp } from '../../../../utils/fs.mts'
import { getOwn, isRecord } from '../../../../utils/objects.mts'

import type { PnpmOrYarnOverrides } from '../../types.mts'
import type { Document } from 'yaml'

export async function readPnpmWorkspaceOverrides(
  pkgPath: string,
  { rootOnly = false } = {},
) {
  const filename =
    (await findUp(PNPM_WORKSPACE_YAML, { cwd: pkgPath })) ??
    path.join(pkgPath, PNPM_WORKSPACE_YAML)
  if (rootOnly && path.dirname(filename) !== path.resolve(pkgPath)) {
    throw new Error(
      `Run socket optimize at the pnpm workspace root: ${path.dirname(filename)}`,
    )
  }
  let source: string | undefined
  try {
    if (rootOnly) {
      const [root, target] = await Promise.all([
        fs.realpath(pkgPath),
        fs.realpath(filename),
      ])
      const relative = path.relative(root, target)
      if (
        relative === '..' ||
        relative.startsWith('..' + path.sep) ||
        path.isAbsolute(relative)
      ) {
        throw new Error(
          `Workspace settings point outside the project: ${filename}`,
        )
      }
    }
    source = await fs.readFile(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
    // Keep a standalone project's workspace limited to the root package.
  }
  const document: Document = parseDocument(source ?? 'packages: []\n', {
    merge: true,
  })
  if (document.errors.length > 0) {
    throw new Error(`Cannot read ${filename}: ${document.errors[0]!.message}`)
  }
  const root = document.contents
  if (isScalar(root) && root.value === null) {
    // YAML represents an explicit null or an empty document with a start
    // marker as a scalar. Replace the node while preserving its comments.
    const mapping = document.createNode({})
    mapping.comment = root.comment ?? null
    mapping.commentBefore = root.commentBefore ?? null
    mapping.spaceBefore = root.spaceBefore ?? false
    document.contents = mapping
  } else if (root !== null && !isMap(root)) {
    throw new Error(`Expected a YAML mapping in ${filename}`)
  }
  const config: unknown = document.toJS()
  const savedOverrides = isRecord(config) ? config[OVERRIDES] : undefined
  if (savedOverrides != null && !isRecord(savedOverrides)) {
    throw new Error(`Expected an overrides mapping in ${filename}`)
  }
  const originalOverrides = (savedOverrides ?? {}) as PnpmOrYarnOverrides
  const overrides = Object.assign(
    Object.create(null) as PnpmOrYarnOverrides,
    originalOverrides,
  )
  return { document, filename, originalOverrides, overrides, source }
}

export type PnpmWorkspaceOverrides = Awaited<
  ReturnType<typeof readPnpmWorkspaceOverrides>
>

export function assertPnpmOverrideChanges(
  before: Record<string, unknown> | null,
  after: unknown,
  expected: PnpmOrYarnOverrides,
): void {
  // A YAML anchor may expose this mapping through another workspace setting.
  if (!isDeepStrictEqual({ ...before, [OVERRIDES]: { ...expected } }, after)) {
    throw new Error(
      'Changing these overrides would change another workspace setting.',
    )
  }
}

export function renderPnpmWorkspaceOverrides(
  { document, originalOverrides, source }: PnpmWorkspaceOverrides,
  overrides: PnpmOrYarnOverrides,
): string | undefined {
  const changes = Object.entries(overrides).filter(
    ([name, spec]) => getOwn(originalOverrides, name) !== spec,
  )
  if (changes.length === 0) {
    return
  }
  const before = document.toJS()
  const existing = document.get(OVERRIDES, true)
  if (isMap(existing)) {
    for (const [name, spec] of changes) {
      existing.set(name, spec)
    }
  } else {
    document.set(OVERRIDES, overrides)
  }
  assertPnpmOverrideChanges(before, document.toJS(), overrides)
  const updated = String(document)
  return source?.includes('\r\n') ? updated.replaceAll('\n', '\r\n') : updated
}

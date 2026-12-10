import { tracksPnpmOverrides } from './package-managers/pnpm/versions.mts'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { readPnpmWorkspaceOverrides } from './package-managers/pnpm/overrides.mts'
import { listPnpmLockfileNames } from './package-managers/pnpm/dependency-graph.mts'
import { PNPM_WORKSPACE_YAML } from '../../constants.mts'
import { safeNpa } from '../../utils/npm-package-arg.mts'
import { hasOwn, isRecord } from '../../utils/objects.mts'

import type { OptimizationChange } from './optimization-transaction.mts'
import type { EnvDetails } from '../../utils/package-environment.mts'

export type OverrideRecord = {
  path: string
  field: 'overrides'
  selector: string
  value: string
  reason: string
}

export function serializeOverrideLedger(entries: OverrideRecord[]): string {
  return `${JSON.stringify({ version: 1, entries }, null, 2)}\n`
}

function isOverrideRecord(entry: unknown): entry is OverrideRecord {
  if (!isRecord(entry)) {
    return false
  }
  const source = entry['path']
  return (
    typeof source === 'string' &&
    source !== '' &&
    !source.includes('\\') &&
    !path.posix.isAbsolute(source) &&
    !source
      .split('/')
      .some(part => part === '' || part === '.' || part === '..') &&
    entry['field'] === 'overrides' &&
    typeof entry['selector'] === 'string' &&
    entry['selector'] !== '' &&
    typeof entry['value'] === 'string' &&
    typeof entry['reason'] === 'string'
  )
}

export async function readOverrideLedger(root: string) {
  const filename = path.join(root, '.socket-optimize.json')
  let before: string
  try {
    if (!(await fs.lstat(filename)).isFile()) {
      throw new Error(`Expected a regular file at ${filename}`)
    }
    before = await fs.readFile(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { filename, before: undefined, entries: [] as OverrideRecord[] }
    }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(before)
  } catch {
    throw new Error(`Invalid JSON in ${filename}`)
  }
  if (!isRecord(parsed) || parsed['version'] !== 1) {
    throw new Error(`Unsupported override ledger version in ${filename}`)
  }
  const entries = parsed['entries']
  if (!Array.isArray(entries) || !entries.every(isOverrideRecord)) {
    throw new Error(`Invalid override records in ${filename}`)
  }
  const keys = entries.map(entry =>
    JSON.stringify([entry.path, entry.selector]),
  )
  if (new Set(keys).size !== keys.length) {
    throw new Error(`Duplicate override record in ${filename}`)
  }
  return { filename, before, entries }
}

// Only claim a newly created selector or an exact match for our prior write.
export function planLedgerUpdate(
  ledger: Awaited<ReturnType<typeof readOverrideLedger>>,
  changes: readonly OptimizationChange[],
  originalOverrides: Readonly<Record<string, string>>,
) {
  // Retire ownership when a user changes or removes a pin, even when this
  // optimize run proposes no package changes. Recreating the old value later
  // must not give Socket ownership of a user-authored pin.
  const owned = new Map<string, OverrideRecord>()
  for (const entry of ledger.entries) {
    if (
      entry.path === PNPM_WORKSPACE_YAML &&
      hasOwn(originalOverrides, entry.selector) &&
      originalOverrides[entry.selector] === entry.value
    ) {
      owned.set(entry.selector, entry)
    }
  }
  let changed = owned.size !== ledger.entries.length
  for (const change of changes) {
    if (change.path !== PNPM_WORKSPACE_YAML || change.field !== 'overrides') {
      continue
    }
    if (change.before !== undefined && !owned.has(change.selector)) {
      continue
    }
    if (typeof change.after === 'string') {
      owned.set(change.selector, {
        path: change.path,
        field: 'overrides',
        selector: change.selector,
        value: change.after,
        reason: change.reason,
      })
      changed = true
    } else if (owned.delete(change.selector)) {
      changed = true
    }
  }
  if (!changed) {
    return undefined
  }
  return {
    filename: ledger.filename,
    before: ledger.before,
    after: serializeOverrideLedger([...owned.values()]),
  }
}

export function overrideInventory(
  source: string,
  overrides: Record<string, string>,
  entries: OverrideRecord[],
  packages: Set<string>,
) {
  const records = new Map(
    entries
      .filter(entry => entry.path === source)
      .map(entry => [entry.selector, entry]),
  )
  return Object.entries(overrides).map(([selector, value]) => {
    const record = records.get(selector)
    const owner = !record
      ? 'untracked'
      : record.value === value
        ? 'socket'
        : 'edited'
    // pnpm also allows parent selectors and version ranges, for which checking
    // a single package name would give a false signal that the pin is unused.
    const active =
      safeNpa(selector)?.name === selector ? packages.has(selector) : null
    const candidate = owner === 'socket' && active === false
    const reason =
      owner === 'untracked'
        ? 'No Socket ownership record'
        : owner === 'edited'
          ? 'Value changed since Socket wrote it'
          : active === null
            ? 'Selector needs manual review'
            : active
              ? 'Package appears in the lockfile graph'
              : 'Package is absent from the lockfile graph'
    return {
      path: source,
      field: 'overrides' as const,
      selector,
      value,
      owner,
      active,
      candidate,
      reason,
    }
  })
}

export async function listOverrideInventory(env: EnvDetails) {
  if (!tracksPnpmOverrides(env)) {
    throw new Error('Override inventory requires pnpm 12 or later.')
  }
  const [ledger, workspace] = await Promise.all([
    readOverrideLedger(env.pkgPath),
    readPnpmWorkspaceOverrides(env.pkgPath, { rootOnly: true }),
  ])
  const packages = await listPnpmLockfileNames(env, {
    cwd: env.pkgPath,
    prod: false,
  })
  return overrideInventory(
    PNPM_WORKSPACE_YAML,
    workspace.originalOverrides,
    ledger.entries,
    packages,
  )
}

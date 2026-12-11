import { tracksPnpmOverrides } from './package-managers/pnpm/versions.mts'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { isMap, parseAllDocuments, parseDocument } from 'yaml'

import { listPnpmLockfileNames } from './package-managers/pnpm/dependency-graph.mts'
import { applyOptimizationFiles } from './optimization-transaction.mts'
import {
  overrideInventory,
  planLedgerUpdate,
  readOverrideLedger,
} from './override-ledger.mts'
import { assertPnpmOverrideChanges } from './package-managers/pnpm/overrides.mts'
import constants, {
  PACKAGE_JSON,
  PNPM,
  PNPM_LOCK_YAML,
  PNPM_WORKSPACE_YAML,
} from '../../constants.mts'
import { getErrorMessageOr } from '../../utils/errors.mts'
import { globWorkspace } from '../../utils/glob.mts'
import { isRecord } from '../../utils/objects.mts'
import { pEach } from '../../utils/promises.mts'
import { spawn } from '../../utils/spawn.mts'

import type { OptimizationFile } from './optimization-transaction.mts'
import type { EnvDetails } from '../../utils/package-environment.mts'

function parseYaml(source: string) {
  const document = parseDocument(source, { merge: true })
  if (document.errors.length) {
    throw document.errors[0]
  }
  return document
}

// Keep every workspace dependency, version and integrity hash in the graph.
// The final document stores override settings separately from resolutions.
export function readPruneLock(source: string) {
  const documents = parseAllDocuments(source).map(document => {
    if (document.errors.length) {
      throw document.errors[0]
    }
    return document.toJS() as unknown
  })
  const lock = documents.pop()
  if (
    !isRecord(lock) ||
    !isRecord(lock['importers']) ||
    !Object.hasOwn(lock['importers'], '.')
  ) {
    throw new Error('Expected a pnpm workspace lockfile.')
  }
  const { overrides, ...graph } = lock
  return { overrides, graph: [...documents, graph] }
}

async function readInputs(root: string) {
  const canonicalRoot = await fs.realpath(root)
  const manifests = await globWorkspace(PNPM, root)
  const files = new Map<string, string>()
  async function capture(relative: string, optional = false) {
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)
    ) {
      throw new Error('Resolver inputs must be inside the workspace.')
    }
    const filename = path.join(root, relative)
    try {
      if (
        (await fs.realpath(filename)) !== path.join(canonicalRoot, relative) ||
        !(await fs.stat(filename)).isFile()
      ) {
        throw new Error(`Cannot verify non-regular input ${relative}.`)
      }
      files.set(relative, await fs.readFile(filename, 'utf8'))
    } catch (error) {
      if (!optional || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
      // A dangling config symlink is not a missing config.
      if (await fs.lstat(filename).catch(() => undefined)) {
        throw error
      }
    }
  }
  const manifestPaths = new Set([
    PACKAGE_JSON,
    PNPM_WORKSPACE_YAML,
    PNPM_LOCK_YAML,
    ...manifests.map(file => path.relative(root, file)),
  ])
  await pEach([...manifestPaths], relative => capture(relative), {
    concurrency: 8,
  })
  await Promise.all(
    [
      '.npmrc',
      '.pnpmfile.cjs',
      '.pnpmfile.mjs',
      'pnpmfile.cjs',
      'pnpmfile.mjs',
    ].map(filename => capture(filename, true)),
  )
  const settings: unknown = parseYaml(files.get(PNPM_WORKSPACE_YAML)!).toJS()
  if (!isRecord(settings)) {
    throw new Error('Expected pnpm workspace settings.')
  }
  const patches = settings['patchedDependencies']
  if (isRecord(patches)) {
    await pEach(
      Object.values(patches),
      async filename => {
        if (typeof filename !== 'string') {
          throw new Error('Expected a project-relative patch path.')
        }
        await capture(path.normalize(filename))
      },
      { concurrency: 8 },
    )
  }
  return files
}

// Materialize only the inputs we understand. Leave projects with custom
// hooks, external dependency sources or redirected paths for manual review.
function unsupportedReason(
  inputs: Map<string, string>,
  lockGraph: unknown[],
): string | undefined {
  if (
    [...inputs.keys()].some(file =>
      /^(?:\.pnpmfile|pnpmfile)\.[cm]js$/.test(file),
    )
  ) {
    return 'This workspace uses a pnpm hook.'
  }
  const settings = parseYaml(inputs.get(PNPM_WORKSPACE_YAML)!).toJS()
  if (
    Object.keys(settings).some(
      key =>
        /(?:dir|path|file)$/i.test(key) ||
        [
          'configDependencies',
          'pnpmfile',
          'globalPnpmfile',
          'packageConfigs',
          'gitBranchLockfile',
          'mergeGitBranchLockfilesBranchPattern',
          'sharedWorkspaceLockfile',
        ].includes(key),
    )
  ) {
    return 'This workspace uses custom pnpm resolver paths or hooks.'
  }
  const npmrc = inputs.get('.npmrc') ?? ''
  if (
    npmrc
      .split(/\r?\n/)
      .some(
        line =>
          !/^(?:\s*(?:[;#].*)?$|\s*(?:registry|@[^:]+:registry|audit|fund)\s*=)/i.test(
            line,
          ),
      )
  ) {
    return 'This workspace has custom .npmrc settings.'
  }
  // Workspace links are reproduced by copying each package.json to the same
  // relative path. File dependencies can depend on tarballs or untracked files.
  for (const [relative, source] of inputs) {
    if (
      path.basename(relative) !== PACKAGE_JSON &&
      relative !== PNPM_WORKSPACE_YAML &&
      relative !== PNPM_LOCK_YAML
    ) {
      continue
    }
    const data: unknown =
      relative === PNPM_LOCK_YAML || relative === PNPM_WORKSPACE_YAML
        ? relative === PNPM_LOCK_YAML
          ? lockGraph
          : parseYaml(source).toJS()
        : JSON.parse(source)
    const pending: unknown[] = [data]
    const visited = new Set<object>()
    while (pending.length) {
      const value = pending.pop()
      if (
        typeof value === 'string' &&
        /^(?:file:|portal:|workspace:(?:[./]|[A-Za-z]:)|link:)/.test(value)
      ) {
        // A lockfile represents normal workspace edges as link: paths.
        if (relative === PNPM_LOCK_YAML && value.startsWith('link:')) {
          continue
        }
        return 'This workspace has a file or link dependency.'
      }
      if (value && typeof value === 'object' && !visited.has(value)) {
        visited.add(value)
        for (const child of Object.values(value)) {
          pending.push(child)
        }
      }
    }
  }
  return undefined
}

function removeSelectors(source: string, selectors: readonly string[]) {
  const doc = parseYaml(source)
  const overrides = doc.get('overrides', true)
  if (!isMap(overrides)) {
    throw new Error('Expected pnpm workspace overrides.')
  }
  const before = doc.toJS()
  const expected = { ...before.overrides }
  for (const selector of selectors) {
    overrides.delete(selector)
    delete expected[selector]
  }
  assertPnpmOverrideChanges(before, doc.toJS(), expected)
  const updated = String(doc)
  return {
    overrides: expected,
    workspace: source.includes('\r\n')
      ? updated.replaceAll('\n', '\r\n')
      : updated,
  }
}

type Row = {
  selector: string
  status: 'retained' | 'would remove' | 'removed'
  reason: string
}
type Resolution = { workspace: string; lock: string }

// Grow a verified set. Each attempt includes all prior accepted removals so
// two pins that are safe separately cannot slip through together.
export async function evaluatePruneCandidates(
  selectors: readonly string[],
  validate: (selectors: string[]) => Promise<Resolution | undefined>,
) {
  const accepted: string[] = []
  const retained: Row[] = []
  let resolution: Resolution | undefined
  if (selectors.length > 1) {
    // Most unused pins can be removed together in one pnpm invocation.
    const combined = await validate([...selectors]).catch(() => undefined)
    if (combined) {
      return { accepted: [...selectors], retained, resolution: combined }
    }
  }
  await pEach(
    selectors,
    async selector => {
      try {
        const result = await validate([...accepted, selector])
        if (result) {
          accepted.push(selector)
          resolution = result
          return
        }
        retained.push({
          selector,
          status: 'retained',
          reason:
            'Removing this pin would change the workspace dependency graph.',
        })
      } catch (error) {
        retained.push({
          selector,
          status: 'retained',
          reason: getErrorMessageOr(
            error,
            'Could not verify this pin offline.',
          ),
        })
      }
    },
    { concurrency: 1 },
  )
  return { accepted, retained, resolution }
}

export async function pruneOverrides(
  env: EnvDetails,
  dryRun: boolean,
): Promise<Row[]> {
  if (!tracksPnpmOverrides(env)) {
    throw new Error('Use pnpm 12 or later to prune overrides.')
  }
  const root = env.pkgPath
  const [ledger, inputs] = await Promise.all([
    readOverrideLedger(root),
    readInputs(root),
  ])
  const workspace = inputs.get(PNPM_WORKSPACE_YAML)!
  const lock = inputs.get(PNPM_LOCK_YAML)!
  const baseline = readPruneLock(lock).graph
  const unsupported = unsupportedReason(inputs, baseline)
  if (unsupported) {
    return Object.keys(parseYaml(workspace).toJS()?.overrides ?? {}).map(
      selector => ({
        selector,
        status: 'retained',
        reason: unsupported,
      }),
    )
  }
  const values: unknown = parseYaml(workspace).toJS()?.overrides ?? {}
  if (!isRecord(values)) {
    throw new Error('Expected pnpm workspace overrides.')
  }
  const overrides = Object.fromEntries(
    Object.entries(values).map(([selector, value]) => {
      if (typeof value !== 'string') {
        throw new Error(`Expected a package spec for ${selector}.`)
      }
      return [selector, value]
    }),
  )
  const inventory = overrideInventory(
    PNPM_WORKSPACE_YAML,
    overrides,
    ledger.entries,
    await listPnpmLockfileNames(env, { cwd: root, prod: false }),
  )
  const candidates = inventory.filter(entry => entry.candidate)
  const rows: Row[] = inventory
    .filter(entry => !entry.candidate)
    .map(entry => ({
      selector: entry.selector,
      status: 'retained',
      reason: entry.reason,
    }))
  async function apply(selectors: readonly string[], resolution?: Resolution) {
    const files: OptimizationFile[] = []
    if (resolution) {
      files.push(
        {
          filename: path.join(root, PNPM_WORKSPACE_YAML),
          before: workspace,
          after: resolution.workspace,
        },
        {
          filename: path.join(root, PNPM_LOCK_YAML),
          before: lock,
          after: resolution.lock,
        },
      )
    }
    const ledgerFile = planLedgerUpdate(
      ledger,
      selectors.map(selector => ({
        path: PNPM_WORKSPACE_YAML,
        field: 'overrides',
        selector,
        before: overrides[selector],
        reason: 'Remove unused override',
      })),
      overrides,
    )
    if (ledgerFile) {
      files.push(ledgerFile)
    }
    if (!files.length) {
      return
    }
    if (
      !isDeepStrictEqual(inputs, await readInputs(root)) ||
      (await readOverrideLedger(root)).before !== ledger.before
    ) {
      throw new Error(
        'Workspace files changed during evaluation. Run the command again.',
      )
    }
    if (dryRun) {
      return
    }
    const result = await applyOptimizationFiles(files)
    if (!result.ok) {
      throw new Error(result.cause ?? result.message)
    }
  }
  if (!candidates.length) {
    await apply([])
    return rows
  }
  const scratch = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-optimize-prune-'),
  )
  try {
    // Finish each write before cleanup can remove the temporary directory.
    await pEach(
      [...inputs],
      async ([relative, source]) => {
        const filename = path.join(scratch, relative)
        await fs.mkdir(path.dirname(filename), { recursive: true })
        await fs.writeFile(filename, source)
      },
      { concurrency: 1 },
    )
    const lockPath = path.join(scratch, PNPM_LOCK_YAML)
    const workspacePath = path.join(scratch, PNPM_WORKSPACE_YAML)
    const { accepted, resolution, retained } = await evaluatePruneCandidates(
      candidates.map(entry => entry.selector),
      async selectors => {
        const { overrides: expected, workspace: updated } = removeSelectors(
          workspace,
          selectors,
        )
        await Promise.all([
          fs.writeFile(workspacePath, updated),
          fs.writeFile(lockPath, lock),
        ])
        try {
          await spawn(
            env.agentExecPath,
            [
              'install',
              '--offline',
              '--lockfile-only',
              '--ignore-scripts',
              '--ignore-pnpmfile',
              '--no-frozen-lockfile',
            ],
            { cwd: scratch, stdio: 'pipe', shell: constants.WIN32 },
          )
        } catch {
          throw new Error('pnpm could not resolve the workspace offline.')
        }
        const resolved = await fs.readFile(lockPath, 'utf8')
        const checked = readPruneLock(resolved)
        if (
          !isDeepStrictEqual(expected, checked.overrides ?? {}) ||
          !isDeepStrictEqual(baseline, checked.graph)
        ) {
          return undefined
        }
        return { workspace: updated, lock: resolved }
      },
    )
    rows.push(...retained)
    await apply(accepted, resolution)
    return [
      ...rows,
      ...accepted.map(selector => ({
        selector,
        status: dryRun ? ('would remove' as const) : ('removed' as const),
        reason: 'All workspace packages resolve to the same graph.',
      })),
    ]
  } finally {
    await fs.rm(scratch, { force: true, recursive: true })
  }
}

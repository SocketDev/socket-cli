import { promises as fs } from 'node:fs'
import path from 'node:path'

import semver from 'semver'

import {
  VENDOR_DIR,
  planArchives,
  readCatalog,
  regularFile,
  selection,
  vendorDirectory,
} from './catalog.mts'
import { rewriteBunLock, rewriteClassicLock, rewriteNpmLock } from './locks.mts'
import { planSettings, resolutionName } from './settings.mts'
import constants, {
  BUN,
  NPM,
  PACKAGE_JSON,
  PNPM,
  PNPM_WORKSPACE_YAML,
  YARN_BERRY,
  YARN_CLASSIC,
} from '../../../constants.mts'
import { SEA_OVERRIDES } from '../../../sea/paths/overrides.mts'
import { getEmbeddedVfsPath } from '../../../sea/runtime.mts'
import { runAgentInstall } from '../../../utils/agent.mts'
import { getErrorMessageOr } from '../../../utils/errors.mts'
import { logger } from '../../../utils/logger.mts'
import { safeNpa } from '../../../utils/npm-package-arg.mts'
import { isRecord } from '../../../utils/objects.mts'
import { spawn } from '../../../utils/spawn.mts'
import { writeAtomicallyWithoutOverwrite } from '../../../utils/write-new-file.mts'
import { getDependencyEntries } from '../get-dependency-entries.mts'
import { readManifestOverrides } from '../manifest-overrides.mts'
import { applyOptimizationFiles } from '../optimization-transaction.mts'

import type { ProductionGraph } from './catalog.mts'
import type { EmbeddedOverride } from '../../../sea/paths/overrides.mts'
import type { EnvDetails } from '../../../utils/package-environment.mts'
import type { OptimizationFile } from '../optimization-transaction.mts'

export function preserveUserOverrides(
  catalog: Map<string, EmbeddedOverride>,
  overrides: Record<string, unknown>,
  resolutions = false,
) {
  const pending = [overrides]
  while (pending.length) {
    for (const [selector, value] of Object.entries(pending.pop()!)) {
      const name = resolutions
        ? resolutionName(selector)
        : safeNpa(selector)?.name
      if (name) {
        catalog.delete(name)
      }
      if (!resolutions && isRecord(value)) {
        pending.push(value)
      }
    }
  }
}

export function yarnProductionVersions(stdout: string) {
  const lines = stdout.trim().split(/\r?\n/u)
  const tree = lines
    .map(line => JSON.parse(line) as unknown)
    .find(entry => isRecord(entry) && entry['type'] === 'tree')
  if (
    !isRecord(tree) ||
    !isRecord(tree['data']) ||
    !Array.isArray(tree['data']['trees'])
  ) {
    throw new Error('Expected a production dependency tree from Yarn Classic.')
  }
  const versions = new Set<string>()
  const pending: unknown[] = [...tree['data']['trees']]
  while (pending.length) {
    const node = pending.pop()
    if (!isRecord(node) || typeof node['name'] !== 'string') {
      throw new Error('Invalid production dependency in the Yarn Classic tree.')
    }
    const { name } = node
    const version = name.slice(name.lastIndexOf('@') + 1)
    if (semver.valid(version)) {
      versions.add(name)
    }
    if (Array.isArray(node['children'])) {
      pending.push(...node['children'])
    }
  }
  return versions
}

export function pnpmProductionGraph(stdout: string): ProductionGraph {
  const projects: unknown = JSON.parse(stdout)
  if (!Array.isArray(projects) || !projects.every(isRecord)) {
    throw new Error('Expected a project list from pnpm.')
  }
  const versions = new Set<string>()
  const archives = new Set<string>()
  const pending: Array<Record<string, unknown>> = [...projects]
  while (pending.length) {
    const node = pending.pop()!
    for (const field of ['dependencies', 'optionalDependencies']) {
      const dependencies = node[field]
      if (!isRecord(dependencies)) {
        continue
      }
      for (const [name, dep] of Object.entries(dependencies)) {
        if (!isRecord(dep)) {
          continue
        }
        const { from, resolved, version } = dep
        if (typeof resolved === 'string' && resolved.startsWith('file:')) {
          const file = resolved.replace(/^file:(?:\.\/)?/u, '')
          if (file.startsWith(`${VENDOR_DIR}/`)) {
            archives.add(file)
          }
        } else if (typeof version === 'string' && semver.valid(version)) {
          versions.add(`${typeof from === 'string' ? from : name}@${version}`)
        }
        pending.push(dep)
      }
    }
  }
  return { versions, archives }
}

export async function readProductionGraph(
  env: EnvDetails,
): Promise<ProductionGraph> {
  const { agent, agentExecPath, agentVersion, pkgPath } = env
  const options = {
    cwd: pkgPath,
    shell: constants.WIN32,
    stdio: 'pipe' as const,
  }
  try {
    if (agent === YARN_CLASSIC) {
      const { stdout } = await spawn(
        agentExecPath,
        ['list', '--prod', '--json'],
        options,
      )
      return { versions: yarnProductionVersions(stdout), archives: new Set() }
    }
    const lockfileOnly = semver.gte(agentVersion, '10.23.0')
    if (
      !lockfileOnly &&
      !(await fs.stat(path.join(pkgPath, 'node_modules'))).isDirectory()
    ) {
      throw new Error('Expected an installed pnpm dependency tree.')
    }
    const { stdout } = await spawn(
      agentExecPath,
      [
        'list',
        '--recursive',
        '--include-workspace-root',
        '--prod',
        '--json',
        '--depth',
        'Infinity',
        ...(lockfileOnly ? ['--lockfile-only'] : []),
      ],
      options,
    )
    return pnpmProductionGraph(stdout)
  } catch (error) {
    throw new Error(
      `Could not read production dependencies with ${agent}. Check the lockfile, install the project dependencies, and retry.`,
      { cause: error },
    )
  }
}

export async function planNativeOptimization(
  env: EnvDetails,
  prod: boolean,
  resources: string,
) {
  const { agent, lockName, lockPath, lockSrc, pkgPath } = env
  if (prod && (agent === BUN || agent === YARN_BERRY)) {
    throw new Error(`--prod is not supported with ${agent}.`)
  }
  if (lockName === constants.BUN_LOCKB) {
    throw new Error('Convert bun.lockb to a text bun.lock first.')
  }
  if (
    path.dirname(lockPath) !== pkgPath ||
    !(await regularFile(lockPath)) ||
    !(await regularFile(path.join(pkgPath, PACKAGE_JSON)))
  ) {
    throw new Error(
      'Run socket optimize at the project root with a lockfile and package.json.',
    )
  }
  const catalog = await readCatalog(resources)
  // Preserve local dependencies, aliases and explicit user pins.
  for (const [, deps] of getDependencyEntries(env.editablePkgJson)) {
    for (const [name, spec] of Object.entries(deps)) {
      if (!catalog.has(name)) {
        continue
      }
      const parsed = safeNpa(`${name}@${spec}`)
      if (!parsed?.registry || parsed.type === 'alias') {
        catalog.delete(name)
      }
    }
  }
  if (agent === NPM || agent === BUN || agent === YARN_CLASSIC) {
    for (const field of ['overrides', 'resolutions'] as const) {
      preserveUserOverrides(
        catalog,
        readManifestOverrides(env.editablePkgJson.content, field),
        field === 'resolutions',
      )
    }
  }
  const production =
    prod && agent !== NPM ? await readProductionGraph(env) : undefined
  const plan = selection(catalog, production)
  const files: OptimizationFile[] = []
  let ledgerFile: OptimizationFile | undefined
  const refresh = agent === PNPM || agent === YARN_BERRY
  if (refresh) {
    if (agent === PNPM) {
      await regularFile(path.join(pkgPath, PNPM_WORKSPACE_YAML))
    }
    const settings = await planSettings(env, plan)
    files.push(...settings.files)
    ledgerFile = settings.ledgerFile
  } else if (agent === NPM) {
    for (const name of ['package-lock.json', 'npm-shrinkwrap.json']) {
      const filename = path.join(pkgPath, name)
      // eslint-disable-next-line no-await-in-loop -- Validate both npm locks before planning a write.
      if (!(await regularFile(filename))) {
        continue
      }
      const before =
        // eslint-disable-next-line no-await-in-loop -- Read only a checked sibling lockfile.
        name === lockName ? lockSrc : await fs.readFile(filename, 'utf8')
      const after = rewriteNpmLock(before, name, plan, prod)
      if (after !== before) {
        files.push({ filename, before, after })
      }
    }
  } else {
    if (agent !== YARN_CLASSIC && agent !== BUN) {
      throw new Error(`Unsupported lockfile: ${lockName}`)
    }
    const after =
      agent === BUN
        ? rewriteBunLock(lockSrc, plan)
        : rewriteClassicLock(lockSrc, plan)
    if (after !== lockSrc) {
      files.push({ filename: lockPath, before: lockSrc, after })
    }
  }
  const archives = await planArchives(pkgPath, resources, plan)
  const changes = plan.changes.sort(
    (a, b) =>
      a.path.localeCompare(b.path) || a.selector.localeCompare(b.selector),
  )
  const summary = {
    addedCount: plan.added.size,
    addedInWorkspaces: 0,
    updatedCount: plan.updated.size,
    updatedInWorkspaces: 0,
    pkgJsonChanged: files.some(
      file => path.basename(file.filename) === PACKAGE_JSON,
    ),
  }
  return { files, archives, changes, summary, refresh, ledgerFile }
}

type OriginalFile = Pick<OptimizationFile, 'filename' | 'before'>

export async function matchesOriginal({ before, filename }: OriginalFile) {
  return (
    ((await regularFile(filename))
      ? await fs.readFile(filename, 'utf8')
      : undefined) === before
  )
}

export async function cleanUpArchives(
  root: string,
  originals: readonly OriginalFile[],
  written: ReadonlyMap<string, Buffer>,
) {
  try {
    // Retain any archive that might already be referenced by a changed file.
    if (!(await Promise.all(originals.map(matchesOriginal))).every(Boolean)) {
      return
    }
    await vendorDirectory(root, false)
  } catch (error) {
    logger.warn(
      `Could not check files for archive cleanup. ${getErrorMessageOr(error, 'Review the project files.')}`,
    )
    return
  }
  await Promise.all(
    [...written].map(async ([file, bytes]) => {
      try {
        if (
          (await regularFile(file)) &&
          (await fs.readFile(file)).equals(bytes)
        ) {
          await fs.unlink(file)
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn(
            `Could not remove ${file}. ${getErrorMessageOr(error, 'Review the archive.')}`,
          )
        }
      }
    }),
  )
}

export async function optimizeNative(
  env: EnvDetails,
  prod: boolean,
  dryRun: boolean,
  resources = getEmbeddedVfsPath(SEA_OVERRIDES),
) {
  const { archives, changes, files, ledgerFile, refresh, summary } =
    await planNativeOptimization(env, prod, resources)
  if (dryRun) {
    return { ok: true as const, data: { ...summary, changes } }
  }
  if (!changes.length && !ledgerFile) {
    return { ok: true as const, data: summary }
  }
  const updateLock = refresh && files.length > 0
  if (ledgerFile && !files.length) {
    files.push(ledgerFile)
  }
  const manifest = {
    filename: path.join(env.pkgPath, PACKAGE_JSON),
    before: env.editablePkgJson.source,
  }
  const lock = { filename: env.lockPath, before: env.lockSrc }
  const written = new Map<string, Buffer>()
  let committed = false
  if (!(await matchesOriginal(manifest))) {
    throw new Error(`Changed since planning: ${manifest.filename}`)
  }
  try {
    if (archives.size) {
      await vendorDirectory(env.pkgPath, true)
    }
    for (const [filename, bytes] of archives) {
      // eslint-disable-next-line no-await-in-loop -- Record ownership before the next exclusive write.
      await writeAtomicallyWithoutOverwrite(filename, temp =>
        fs.writeFile(temp, bytes),
      )
      written.set(filename, bytes)
    }
    if (written.size && !(await matchesOriginal(manifest))) {
      throw new Error(`Changed since planning: ${manifest.filename}`)
    }
    const result = await applyOptimizationFiles(
      files,
      updateLock
        ? {
            lock: { filename: env.lockPath, before: Buffer.from(env.lockSrc) },
            afterInstall: ledgerFile,
            async install() {
              await runAgentInstall(env, {
                args:
                  env.agent === PNPM
                    ? ['--lockfile-only', '--ignore-scripts']
                    : ['--mode=update-lockfile'],
                stdio: 'pipe',
              })
              return { ok: true, data: undefined }
            },
          }
        : undefined,
    )
    committed = result.ok
    if (!result.ok) {
      return result
    }
    return { ok: true as const, data: summary }
  } finally {
    if (!committed && written.size) {
      await cleanUpArchives(env.pkgPath, [manifest, lock, ...files], written)
    }
  }
}

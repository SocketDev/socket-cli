import { resolvePackageManager } from './package-managers/resolve.mts'
import {
  readPnpmWorkspaceOverrides,
  renderPnpmWorkspaceOverrides,
} from './package-managers/pnpm/overrides.mts'
import { usesPnpmWorkspaceOverrides } from './package-managers/pnpm/versions.mts'
import { promises as fs } from 'node:fs'
import path from 'node:path'

import semver from 'semver'

import { getDependencyEntries } from './get-dependency-entries.mts'
import { CMD_NAME } from './shared.mts'
import {
  readManifestOverrides,
  writeManifestOverrides,
} from './manifest-overrides.mts'
import { npm } from './package-managers/npm.mts'
import { yarnClassic } from './package-managers/yarn/classic.mts'
import {
  NPM,
  PACKAGE_JSON,
  PNPM,
  PNPM_WORKSPACE_YAML,
} from '../../constants.mts'
import { cmdPrefixMessage } from '../../utils/cmd.mts'
import { globWorkspace } from '../../utils/glob.mts'
import { safeNpa } from '../../utils/npm-package-arg.mts'
import { hasOwn, toSortedObject } from '../../utils/objects.mts'
import { getManifestData, readPackageJson } from '../../utils/packages.mts'
import { normalizePath } from '../../utils/path.mts'
import { pEach } from '../../utils/promises.mts'
import { getMajor } from '../../utils/semver.mts'
import { spawn } from '../../utils/spawn.mts'
import { Spinner } from '../../utils/spinner.mts'

import type { PackageManager } from './package-managers/types.mts'
import type { Overrides } from './types.mts'
import type {
  OptimizationChange,
  OptimizationFile,
} from './optimization-transaction.mts'
import type { OverrideRecord } from './override-ledger.mts'
import type { Logger } from '../../utils/logger.mts'
import type { AliasResult } from '../../utils/npm-package-arg.mts'
import type { EnvDetails } from '../../utils/package-environment.mts'
import type { EditablePackageJson, PackageJson } from '../../utils/packages.mts'

type AddOverridesOptions = {
  ownership?: OverrideRecord[] | undefined
  logger?: Logger | undefined
  pin?: boolean | undefined
  prod?: boolean | undefined
  spinner?: Spinner | undefined
}
type AddOverridesState = {
  added: Set<string>
  addedInWorkspaces: Set<string>
  updated: Set<string>
  updatedInWorkspaces: Set<string>
}

const manifestNpmOverrides = getManifestData(NPM)

/**
 * Resolve a Socket override's selected manifest version through npm itself.
 * This preserves the project's npm registry, auth, and cache configuration
 * without importing the registry package's Pacote-backed helper.
 */
async function fetchPackageVersion(
  spec: string,
  npmExecPath: string,
  cwd: string,
): Promise<string | undefined> {
  const parsed = safeNpa(spec)
  if (!parsed) {
    return undefined
  }
  const npmSpec = parsed as AliasResult
  const packageName =
    npmSpec.type === 'alias' ? npmSpec.subSpec.name : npmSpec.name
  const packageSpec =
    npmSpec.type === 'alias' ? npmSpec.subSpec.rawSpec : npmSpec.rawSpec
  if (!packageName || !packageSpec) {
    return undefined
  }

  try {
    const { stdout } = await spawn(
      npmExecPath,
      ['view', `${packageName}@${packageSpec}`, 'version', '--json'],
      { cwd, stdio: 'pipe' },
    )
    const parsedOutput: unknown = JSON.parse(stdout)
    if (typeof parsedOutput === 'string') {
      return parsedOutput
    }
    if (Array.isArray(parsedOutput)) {
      const versions = parsedOutput.filter(
        (version): version is string => typeof version === 'string',
      )
      return semver.maxSatisfying(versions, packageSpec) ?? undefined
    }
  } catch {
    // Pacote-backed registry.fetchPackageManifest also returns null on failure.
  }
  return undefined
}

function project(dir: string, editor: EditablePackageJson) {
  return {
    dir,
    filename: path.join(dir, PACKAGE_JSON),
    editor,
    entries: getDependencyEntries(editor),
    changed: false,
  }
}

async function getWorkspaceMemberDirs(
  agent: EnvDetails['agent'],
  root: string,
) {
  const resolvedRoot = await fs.realpath(root)
  const rootManifest = path.join(root, PACKAGE_JSON)
  const filenames = [rootManifest, ...(await globWorkspace(agent, root))]
  const seen = new Set<string>()
  const memberDirs: string[] = []
  // A workspace pattern can match a parent directory or follow a symlink
  // outside the project. Check the manifest itself before planning any writes.
  const resolved = await Promise.all(
    filenames.map(filename => fs.realpath(filename)),
  )
  for (let i = 0, { length } = filenames; i < length; i += 1) {
    const filename = filenames[i]!
    const target = resolved[i]!
    const relative = path.relative(resolvedRoot, target)
    if (
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error(`Workspace manifest is outside the project: ${filename}`)
    }
    if (i > 0 && !seen.has(target)) {
      memberDirs.push(path.dirname(filename))
    }
    seen.add(target)
  }
  return memberDirs
}

export async function addOverrides(
  pkgEnvDetails: EnvDetails,
  pkgPath: string,
  options?: AddOverridesOptions | undefined,
) {
  const files: OptimizationFile[] = []
  const changes: OptimizationChange[] = []
  const {
    agent,
    lockName,
    lockSrc,
    npmExecPath,
    pkgPath: rootPath,
  } = pkgEnvDetails
  const { logger, pin, prod, spinner } = options ?? {}
  const state: AddOverridesState = {
    added: new Set(),
    addedInWorkspaces: new Set(),
    updated: new Set(),
    updatedInWorkspaces: new Set(),
  }
  const memberDirs = await getWorkspaceMemberDirs(agent, rootPath)
  const packageManager = resolvePackageManager(agent)
  const isPnpm = agent === PNPM
  const pnpmHasLockfileList = usesPnpmWorkspaceOverrides(pkgEnvDetails)
  const isWorkspace = memberDirs.length > 0
  if (isWorkspace && isPnpm && !pnpmHasLockfileList && npmExecPath === NPM) {
    spinner?.stop()
    logger?.warn(
      cmdPrefixMessage(
        CMD_NAME,
        `${agent} workspace support requires \`npm ls\`, falling back to \`${agent} list\``,
      ),
    )
    spinner?.start()
  }

  const overrideTargets: Array<{
    manager: PackageManager
    workspaceFile?: string
    overrides: Overrides
  }> = []
  const manifestTarget = (manager: PackageManager) => ({
    manager,
    overrides: readManifestOverrides(
      pkgEnvDetails.editablePkgJson.content,
      manager.manifestField,
    ),
  })
  // pnpm 11 moved its settings out of the package.json pnpm field.
  const pnpmWorkspaceOverrides = pnpmHasLockfileList
    ? await readPnpmWorkspaceOverrides(rootPath, {
        rootOnly: true,
      })
    : undefined
  const owned = new Map(
    options?.ownership
      ?.filter(entry => entry.path === PNPM_WORKSPACE_YAML)
      .map(entry => [entry.selector, entry.value]),
  )
  if (!isWorkspace && !pkgEnvDetails.editablePkgJson.content['private']) {
    overrideTargets.push(manifestTarget(npm), manifestTarget(yarnClassic))
  } else if (!pnpmWorkspaceOverrides) {
    overrideTargets.push(manifestTarget(packageManager))
  }
  if (pnpmWorkspaceOverrides) {
    overrideTargets.push({
      manager: packageManager,
      workspaceFile: pnpmWorkspaceOverrides.filename,
      overrides: pnpmWorkspaceOverrides.overrides,
    })
  }

  // The package graph is shared by all override candidates.
  const listing =
    prod || pnpmHasLockfileList
      ? await packageManager.listPackages(pkgEnvDetails, {
          cwd: pkgPath,
          npmExecPath,
          prod: !!prod,
        })
      : undefined

  const root = project(rootPath, pkgEnvDetails.editablePkgJson)
  const projects = [root]
  await pEach(
    memberDirs,
    async dir => {
      const editor = await readPackageJson(dir, { editable: true })
      if (!editor) {
        throw new Error(`Cannot read workspace manifest in ${dir}`)
      }
      projects.push(project(dir, editor))
    },
    { concurrency: 3 },
  )

  // Preserve version-specific overrides. A new unqualified override for the
  // same package can change the result for the other versions in the tree.
  const qualifiedOverrideNames = new Set<string>()
  for (const { overrides } of overrideTargets) {
    for (const selector of Object.keys(overrides)) {
      const name = safeNpa(selector)?.name
      if (name && name !== selector) {
        qualifiedOverrideNames.add(name)
      }
    }
  }

  // Chunk package names to process them in parallel 3 at a time.
  await pEach(
    manifestNpmOverrides ?? [],
    async ({ 1: data }) => {
      const { name: sockRegPkgName, package: origPkgName, version } = data
      const major = getMajor(version)!
      const sockOverridePrefix = `npm:${sockRegPkgName}@`
      const sockOverrideSpec = `${sockOverridePrefix}${pin ? version : `^${major}`}`
      // A root override applies throughout the workspace. Leave the package
      // alone if a project chose its own override, local source or alias.
      if (
        qualifiedOverrideNames.has(origPkgName) ||
        (options?.ownership &&
          pnpmWorkspaceOverrides &&
          hasOwn(pnpmWorkspaceOverrides.originalOverrides, origPkgName) &&
          owned.get(origPkgName) !==
            pnpmWorkspaceOverrides.originalOverrides[origPkgName]) ||
        overrideTargets.some(({ overrides }) => {
          if (!hasOwn(overrides, origPkgName)) {
            return false
          }
          const spec = overrides[origPkgName]
          return !(
            typeof spec === 'string' &&
            (spec.startsWith(sockOverridePrefix) ||
              (spec === `$${origPkgName}` &&
                root.entries.some(([, deps]) =>
                  deps[origPkgName]?.startsWith(sockOverridePrefix),
                )))
          )
        }) ||
        projects.some(({ entries }) =>
          entries.some(([, deps]) => {
            const spec = deps[origPkgName]
            if (!spec || spec.startsWith(sockOverridePrefix)) {
              return false
            }
            const parsed = safeNpa(`${origPkgName}@${spec}`)
            return !parsed?.registry || parsed.type === 'alias'
          }),
        )
      ) {
        return
      }

      const inGraph =
        listing === undefined
          ? packageManager.lockfileIncludes(lockSrc, origPkgName, lockName)
          : typeof listing === 'string'
            ? packageManager.listingIncludes(listing, origPkgName)
            : listing.has(origPkgName)
      const skipDevSpec = prod && !inGraph
      let origDepAlias: string | undefined
      // npm requires every direct declaration affected by the root override
      // to use its exact spec, including in workspace members.
      const rootSocketSpec = root.entries.find(([, deps]) =>
        deps[origPkgName]?.startsWith(sockOverridePrefix),
      )?.[1][origPkgName]
      const directSpec =
        agent === NPM && !pin && rootSocketSpec
          ? rootSocketSpec
          : sockOverrideSpec
      for (const current of projects) {
        for (const [field, depObj] of current.entries) {
          if (skipDevSpec && field === 'devDependencies') {
            continue
          }
          const origSpec = depObj[origPkgName]
          if (!origSpec) {
            continue
          }
          if (
            agent === NPM
              ? origSpec !== directSpec
              : !origSpec.startsWith(sockOverridePrefix)
          ) {
            changes.push({
              path: normalizePath(path.relative(rootPath, current.filename)),
              field,
              selector: origPkgName,
              before: origSpec,
              after: directSpec,
              reason: 'Use the Socket registry package for this dependency',
            })
            depObj[origPkgName] = directSpec
            current.changed = true
            state.added.add(sockRegPkgName)
            if (current !== root) {
              state.addedInWorkspaces.add(path.relative(rootPath, current.dir))
            }
          }
          if (current === root) {
            origDepAlias = depObj[origPkgName]
          }
        }
      }
      const devOnly =
        skipDevSpec &&
        projects.some(({ editor }) =>
          hasOwn(editor.content.devDependencies ?? {}, origPkgName),
        )
      const requireGraph = pnpmHasLockfileList || devOnly
      // Chunk package names to process them in parallel 3 at a time.
      await pEach(
        overrideTargets,
        async ({ manager, overrides, workspaceFile }) => {
          const overrideExists = hasOwn(overrides, origPkgName)
          if (inGraph || (overrideExists && !requireGraph)) {
            const oldSpec = overrideExists ? overrides[origPkgName]! : undefined
            let newSpec = sockOverrideSpec
            if (manager === npm && origDepAlias) {
              // With npm one may not set an override for a package that one directly
              // depends on unless both the dependency and the override itself share
              // the exact same spec. To make this limitation easier to deal with,
              // overrides may also be defined as a reference to a spec for a direct
              // dependency by prefixing the name of the package to match the version
              // of with a $.
              // https://docs.npmjs.com/cli/v8/configuring-npm/package-json#overrides
              newSpec = `$${origPkgName}`
            } else if (typeof oldSpec === 'string') {
              const thisSpec = oldSpec.startsWith('$')
                ? origDepAlias || newSpec
                : oldSpec || newSpec
              if (thisSpec.startsWith(sockOverridePrefix)) {
                if (
                  pin &&
                  getMajor(
                    // Check the validity of the spec by parsing it with npm-package-arg
                    // and seeing if it will coerce to a version. semver.coerce
                    // will strip leading v's, carets (^), comparators (<,<=,>,>=,=),
                    // and tildes (~). If not coerced to a valid version then
                    // default to the manifest entry version.
                    semver.coerce(
                      (safeNpa(thisSpec) as AliasResult).subSpec.rawSpec,
                    )?.version ?? version,
                  ) !== major
                ) {
                  const otherVersion = await fetchPackageVersion(
                    thisSpec,
                    npmExecPath,
                    pkgPath,
                  )
                  if (otherVersion && otherVersion !== version) {
                    newSpec = `${sockOverridePrefix}${pin ? otherVersion : `^${getMajor(otherVersion)!}`}`
                  }
                }
              } else {
                newSpec = oldSpec
              }
            }
            if (newSpec !== oldSpec) {
              changes.push({
                path: normalizePath(
                  path.relative(rootPath, workspaceFile ?? root.filename),
                ),
                field: workspaceFile ? 'overrides' : manager.manifestField,
                selector: origPkgName,
                before: oldSpec,
                after: newSpec,
                reason:
                  'Use the Socket registry package during dependency resolution',
              })
              overrides[origPkgName] = newSpec
              const addedOrUpdated = overrideExists ? 'updated' : 'added'
              state[addedOrUpdated].add(sockRegPkgName)
              if (!workspaceFile) {
                root.changed = true
              }
            }
          }
        },
        { concurrency: 3 },
      )
    },
    { concurrency: 3 },
  )

  for (const current of projects) {
    if (!current.changed) {
      continue
    }
    const workspace =
      current === root ? 'root' : path.relative(rootPath, current.dir)
    spinner?.setText(`Adding overrides to ${workspace}...`)
    current.editor.update(Object.fromEntries(current.entries) as PackageJson)
    if (current === root) {
      for (const { manager, overrides, workspaceFile } of overrideTargets) {
        if (!workspaceFile) {
          writeManifestOverrides(
            current.editor,
            manager.manifestField,
            toSortedObject(overrides),
          )
        }
      }
    }
    if (current.editor.willSave()) {
      files.push({
        filename: current.filename,
        before: current.editor.source,
        after: current.editor.serialize(),
      })
    }
  }
  if (pnpmWorkspaceOverrides) {
    const after = renderPnpmWorkspaceOverrides(
      pnpmWorkspaceOverrides,
      toSortedObject(pnpmWorkspaceOverrides.overrides),
    )
    if (after !== undefined) {
      files.push({
        filename: pnpmWorkspaceOverrides.filename,
        before: pnpmWorkspaceOverrides.source,
        after,
      })
    }
  }

  return {
    files,
    changes,
    originalOverrides: pnpmWorkspaceOverrides?.originalOverrides,
    state,
  }
}

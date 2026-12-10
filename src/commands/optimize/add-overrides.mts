import path from 'node:path'

import semver from 'semver'

import { lsStdoutIncludes } from './deps-includes-by-agent.mts'
import { getDependencyEntries } from './get-dependency-entries.mts'
import {
  getOverridesData,
  getOverridesDataNpm,
  getOverridesDataYarnClassic,
  readPnpmWorkspaceOverrides,
} from './get-overrides-by-agent.mts'
import { lockSrcIncludes } from './lockfile-includes-by-agent.mts'
import { listPackages } from './ls-by-agent.mts'
import { CMD_NAME } from './shared.mts'
import {
  updateManifest,
  updatePnpmWorkspaceOverrides,
} from './update-manifest-by-agent.mts'
import { NPM, PNPM } from '../../constants.mts'
import { cmdPrefixMessage } from '../../utils/cmd.mts'
import { globWorkspace } from '../../utils/glob.mts'
import { safeNpa } from '../../utils/npm-package-arg.mts'
import { hasOwn, toSortedObject } from '../../utils/objects.mts'
import { getManifestData } from '../../utils/packages.mts'
import { pEach } from '../../utils/promises.mts'
import { getMajor } from '../../utils/semver.mts'
import { spawn } from '../../utils/spawn.mts'
import { Spinner } from '../../utils/spinner.mts'

import type { GetOverridesResult } from './get-overrides-by-agent.mts'
import type { Logger } from '../../utils/logger.mts'
import type { AliasResult } from '../../utils/npm-package-arg.mts'
import type { EnvDetails } from '../../utils/package-environment.mts'
import type { PackageJson } from '../../utils/packages.mts'

type AddOverridesOptions = {
  logger?: Logger | undefined
  pin?: boolean | undefined
  prod?: boolean | undefined
  spinner?: Spinner | undefined
  state?: AddOverridesState | undefined
}
type AddOverridesState = {
  added: Set<string>
  addedInWorkspaces: Set<string>
  updated: Set<string>
  updatedInWorkspaces: Set<string>
  warnedPnpmWorkspaceRequiresNpm: boolean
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

export async function addOverrides(
  pkgEnvDetails: EnvDetails,
  pkgPath: string,
  options?: AddOverridesOptions | undefined,
): Promise<AddOverridesState> {
  const {
    agent,
    agentVersion,
    lockName,
    lockSrc,
    npmExecPath,
    pkgPath: rootPath,
  } = pkgEnvDetails
  const {
    logger,
    pin,
    prod,
    spinner,
    state = {
      added: new Set(),
      addedInWorkspaces: new Set(),
      updated: new Set(),
      updatedInWorkspaces: new Set(),
      warnedPnpmWorkspaceRequiresNpm: false,
    },
  } = { __proto__: null, ...options } as AddOverridesOptions
  const workspacePkgJsonPaths = await globWorkspace(agent, pkgPath)
  const isPnpm = agent === PNPM
  const pnpmHasLockfileList = isPnpm && agentVersion.major >= 11
  const isWorkspace = workspacePkgJsonPaths.length > 0
  const isWorkspaceRoot = pkgPath === rootPath
  const isLockScanned = isWorkspaceRoot && !prod
  const workspace = isWorkspaceRoot ? 'root' : path.relative(rootPath, pkgPath)
  if (
    isWorkspace &&
    isPnpm &&
    !pnpmHasLockfileList &&
    // npmExecPath will === the agent name IF it CANNOT be resolved.
    npmExecPath === NPM &&
    !state.warnedPnpmWorkspaceRequiresNpm
  ) {
    state.warnedPnpmWorkspaceRequiresNpm = true
    spinner?.stop()
    logger?.warn(
      cmdPrefixMessage(
        CMD_NAME,
        `${agent} workspace support requires \`npm ls\`, falling back to \`${agent} list\``,
      ),
    )
    spinner?.start()
  }

  const overridesDataObjects = [] as GetOverridesResult[]
  // pnpm 11 moved its settings out of the package.json pnpm field.
  const pnpmWorkspaceOverrides =
    isWorkspaceRoot && isPnpm && agentVersion.major >= 11
      ? await readPnpmWorkspaceOverrides(rootPath)
      : undefined
  if (!isWorkspace && !pkgEnvDetails.editablePkgJson.content['private']) {
    overridesDataObjects.push(
      getOverridesDataNpm(pkgEnvDetails),
      getOverridesDataYarnClassic(pkgEnvDetails),
    )
  } else if (!pnpmWorkspaceOverrides) {
    overridesDataObjects.push(getOverridesData(pkgEnvDetails))
  }
  if (pnpmWorkspaceOverrides) {
    overridesDataObjects.push({
      type: PNPM,
      overrides: pnpmWorkspaceOverrides.overrides,
    })
  }

  // The package graph is shared by all override candidates.
  const thingToScan = isLockScanned
    ? lockSrc
    : isWorkspaceRoot
      ? await listPackages(pkgEnvDetails, { cwd: pkgPath, npmExecPath })
      : ''

  const depAliasMap = new Map<string, string>()
  const depEntries = getDependencyEntries(pkgEnvDetails)

  const addingText = `Adding overrides to ${workspace}...`
  let loggedAddingText = false

  // Chunk package names to process them in parallel 3 at a time.
  await pEach(
    manifestNpmOverrides ?? [],
    async ({ 1: data }) => {
      const { name: sockRegPkgName, package: origPkgName, version } = data
      const major = getMajor(version)!
      const sockOverridePrefix = `npm:${sockRegPkgName}@`
      const sockOverrideSpec = `${sockOverridePrefix}${pin ? version : `^${major}`}`
      const inGraph = isLockScanned
        ? lockSrcIncludes(pkgEnvDetails, thingToScan, origPkgName, lockName)
        : lsStdoutIncludes(pkgEnvDetails, thingToScan, origPkgName)
      const skipDevSpec = prod && !inGraph
      for (const [field, depObj] of depEntries) {
        if (skipDevSpec && field === 'devDependencies') {
          continue
        }
        const sockSpec = hasOwn(depObj, sockRegPkgName)
          ? depObj[sockRegPkgName]
          : undefined
        if (sockSpec) {
          depAliasMap.set(sockRegPkgName, sockSpec)
        }
        const origSpec = hasOwn(depObj, origPkgName)
          ? depObj[origPkgName]
          : undefined
        if (origSpec) {
          let thisSpec = origSpec
          // Add package aliases for direct dependencies to avoid npm EOVERRIDE
          // errors...
          // https://docs.npmjs.com/cli/v8/using-npm/package-spec#aliases
          if (
            // ...if the spec doesn't start with a valid Socket override.
            !(
              thisSpec.startsWith(sockOverridePrefix) &&
              // Check the validity of the spec by parsing it with npm-package-arg
              // and seeing if it will coerce to a version.
              semver.coerce((safeNpa(thisSpec) as AliasResult).subSpec.rawSpec)
                ?.version
            )
          ) {
            thisSpec = sockOverrideSpec
            depObj[origPkgName] = thisSpec
            state.added.add(sockRegPkgName)
            if (!isWorkspaceRoot) {
              state.addedInWorkspaces.add(workspace)
            }
            if (!loggedAddingText) {
              spinner?.setText(addingText)
              loggedAddingText = true
            }
          }
          depAliasMap.set(origPkgName, thisSpec)
        }
      }
      if (isWorkspaceRoot) {
        const devOnly =
          skipDevSpec &&
          hasOwn(
            pkgEnvDetails.editablePkgJson.content.devDependencies ?? {},
            origPkgName,
          )
        const requireGraph = (prod && pnpmHasLockfileList) || devOnly
        // Chunk package names to process them in parallel 3 at a time.
        await pEach(
          overridesDataObjects,
          async ({ overrides, type }) => {
            const overrideExists = hasOwn(overrides, origPkgName)
            if (inGraph || (overrideExists && !requireGraph)) {
              const oldSpec = overrideExists
                ? overrides[origPkgName]!
                : undefined
              const origDepAlias = depAliasMap.get(origPkgName)
              const sockRegDepAlias = depAliasMap.get(sockRegPkgName)
              const depAlias = sockRegDepAlias ?? origDepAlias
              let newSpec = sockOverrideSpec
              if (type === NPM && depAlias) {
                // With npm one may not set an override for a package that one directly
                // depends on unless both the dependency and the override itself share
                // the exact same spec. To make this limitation easier to deal with,
                // overrides may also be defined as a reference to a spec for a direct
                // dependency by prefixing the name of the package to match the version
                // of with a $.
                // https://docs.npmjs.com/cli/v8/configuring-npm/package-json#overrides
                newSpec = `$${sockRegDepAlias ? sockRegPkgName : origPkgName}`
              } else if (typeof oldSpec === 'string') {
                const thisSpec = oldSpec.startsWith('$')
                  ? depAlias || newSpec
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
                overrides[origPkgName] = newSpec
                const addedOrUpdated = overrideExists ? 'updated' : 'added'
                state[addedOrUpdated].add(sockRegPkgName)
                if (!loggedAddingText) {
                  spinner?.setText(addingText)
                  loggedAddingText = true
                }
              }
            }
          },
          { concurrency: 3 },
        )
      }
    },
    { concurrency: 3 },
  )

  if (isWorkspace) {
    // Chunk package names to process them in parallel 3 at a time.
    await pEach(
      workspacePkgJsonPaths,
      async workspacePkgJsonPath => {
        const otherState = await addOverrides(
          pkgEnvDetails,
          path.dirname(workspacePkgJsonPath),
          {
            logger,
            pin,
            prod,
            spinner,
          },
        )
        for (const key of [
          'added',
          'addedInWorkspaces',
          'updated',
          'updatedInWorkspaces',
        ] satisfies
          // Here we're just telling TS that we're looping over key names
          // of the type and that they're all Set<string> props.
          Array<
            keyof Pick<
              AddOverridesState,
              'added' | 'addedInWorkspaces' | 'updated' | 'updatedInWorkspaces'
            >
          >) {
          for (const value of otherState[key]) {
            state[key].add(value)
          }
        }
      },
      { concurrency: 3 },
    )
  }

  if (state.added.size > 0 || state.updated.size > 0) {
    pkgEnvDetails.editablePkgJson.update(
      Object.fromEntries(depEntries) as PackageJson,
    )
    if (isWorkspaceRoot) {
      for (const { overrides, type } of overridesDataObjects) {
        if (type !== PNPM || !pnpmWorkspaceOverrides) {
          updateManifest(
            type,
            pkgEnvDetails.editablePkgJson,
            toSortedObject(overrides),
          )
        }
      }
      if (pnpmWorkspaceOverrides) {
        await updatePnpmWorkspaceOverrides(
          pnpmWorkspaceOverrides,
          toSortedObject(pnpmWorkspaceOverrides.overrides),
        )
      }
    }
    await pkgEnvDetails.editablePkgJson.save()
  }

  return state
}

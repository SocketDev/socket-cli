import path from 'node:path'

import semver from 'semver'
import { parseAllDocuments } from 'yaml'

import { VENDOR_DIR, vendorPath } from './catalog.mts'
import { PACKAGE_JSON, PNPM, PNPM_WORKSPACE_YAML } from '../../../constants.mts'
import { acceptsUpstreamVersion } from '../../../sea/paths/overrides.mts'
import { safeNpa } from '../../../utils/npm-package-arg.mts'
import { isRecord } from '../../../utils/objects.mts'
import { readPackageJson } from '../../../utils/packages.mts'
import {
  readManifestOverrides,
  writeManifestOverrides,
} from '../manifest-overrides.mts'
import { planLedgerUpdate, readOverrideLedger } from '../override-ledger.mts'
import {
  readPnpmWorkspaceOverrides,
  renderPnpmWorkspaceOverrides,
} from '../package-managers/pnpm/overrides.mts'
import {
  tracksPnpmOverrides,
  usesPnpmWorkspaceOverrides,
} from '../package-managers/pnpm/versions.mts'

import type { Selection } from './catalog.mts'
import type { EmbeddedOverride } from '../../../sea/paths/overrides.mts'
import type { EnvDetails } from '../../../utils/package-environment.mts'
import type { OptimizationFile } from '../optimization-transaction.mts'

export function resolutionName(selector: string) {
  const name = /(?:^|\/)((?:@[^/@]+\/)?[^/@]+)(?:@[^/]*)?$/u.exec(selector)?.[1]
  return name ? safeNpa(name)?.name : undefined
}

export function pnpmSelectorName(selector: string) {
  // A > after @, a space, or | belongs to a semver range.
  const delimiter = /[^ |@]>/u.exec(selector)
  const target = delimiter ? selector.slice(delimiter.index + 2) : selector
  return safeNpa(target.trim())?.name
}

export function lockedSelectors(
  source: string,
  pnpm: boolean,
  catalog?: ReadonlyMap<string, EmbeddedOverride>,
) {
  const documents = parseAllDocuments(source)
  for (const doc of documents) {
    if (doc.errors.length) {
      throw doc.errors[0]
    }
  }
  // pnpm can prepend a separate document with its tool dependencies.
  const lock: unknown = documents.at(-1)?.toJS({ maxAliasCount: 0 })
  if (!isRecord(lock) || (!pnpm && documents.length !== 1)) {
    throw new Error('Expected a package dependency lockfile.')
  }
  const selectors = new Map<string, string>()
  if (pnpm) {
    if (!['9.0', '6.0', '5.4'].includes(String(lock['lockfileVersion']))) {
      throw new Error('Update the pnpm lockfile with pnpm 7 or later.')
    }
    const packages = lock['packages']
    for (const [key, value] of Object.entries(
      isRecord(packages) ? packages : {},
    )) {
      if (
        !isRecord(value) ||
        !isRecord(value['resolution']) ||
        !value['resolution']['integrity'] ||
        value['resolution']['tarball']
      ) {
        continue
      }
      const match =
        /^\/?((?:@[^/]+\/)?[^/@]+)[@/](\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?:$|[(_])/u.exec(
          key,
        )
      if (match && (!catalog || catalog.has(match[1]!))) {
        selectors.set(`${match[1]}@${match[2]}`, match[1]!)
      }
    }
  } else {
    const blocked = new Set<string>()
    for (const value of Object.values(lock)) {
      if (!isRecord(value) || typeof value['resolution'] !== 'string') {
        continue
      }
      const match = /^((?:@[^/]+\/)?[^@]+)@(.+)$/u.exec(value['resolution'])
      const [, name, ref] = match ?? []
      if (!name || !ref || (catalog && !catalog.has(name))) {
        continue
      }
      const version = ref.startsWith('npm:') && semver.valid(ref.slice(4))
      const pkg = catalog?.get(name)
      if (!version || (pkg && !acceptsUpstreamVersion(pkg, version))) {
        blocked.add(name)
      } else {
        selectors.set(name, name)
      }
    }
    // A bare Yarn resolution applies to all descriptors for this package.
    for (const name of blocked) {
      selectors.delete(name)
    }
  }
  return selectors
}

// Use the settings file read by this major. Let the package manager compute
// its own lockfile graph, including peer suffixes and Yarn cache checksums.
export async function planSettings(env: EnvDetails, plan: Selection) {
  const pnpm = env.agent === PNPM
  const [workspace, editor, ledger] = await Promise.all([
    usesPnpmWorkspaceOverrides(env)
      ? readPnpmWorkspaceOverrides(env.pkgPath, { rootOnly: true })
      : undefined,
    readPackageJson(env.pkgPath, { editable: true }),
    tracksPnpmOverrides(env) ? readOverrideLedger(env.pkgPath) : undefined,
  ])
  const field = pnpm ? 'pnpm.overrides' : 'resolutions'
  const saved =
    workspace?.originalOverrides ?? readManifestOverrides(editor.content, field)
  const additions: Record<string, string> = Object.create(null)
  const filename = workspace ? PNPM_WORKSPACE_YAML : PACKAGE_JSON
  const { catalog, production } = plan
  const selectors = lockedSelectors(env.lockSrc, pnpm, catalog)
  const existing = new Set<string>()
  // A managed archive can replace the upstream entry in the next lockfile.
  // Verify current archives even when a user's other pins block new edits.
  for (const [selector, value] of Object.entries(saved)) {
    const name = pnpm ? pnpmSelectorName(selector) : resolutionName(selector)
    const pkg = name && catalog.get(name)
    if (!name) {
      continue
    }
    const version =
      pnpm &&
      selector.startsWith(`${name}@`) &&
      semver.valid(selector.slice(name.length + 1))
    const prefix = `file:./${VENDOR_DIR}/${name.replace(/^@/u, '').replace('/', '__')}-`
    if (
      !pkg ||
      (pnpm ? !version : selector !== name) ||
      typeof value !== 'string' ||
      !value.startsWith(prefix) ||
      !/^\d+\.\d+\.\d+-[0-9a-f]{20}\.tgz$/u.test(value.slice(prefix.length))
    ) {
      existing.add(name)
      continue
    }
    if (production && !production.archives.has(value.slice('file:./'.length))) {
      continue
    }
    if (value === `file:./${vendorPath(pkg)}`) {
      plan.select(
        pkg,
        filename,
        workspace ? 'overrides' : field,
        selector,
        value,
        value,
      )
    } else if (
      acceptsUpstreamVersion(pkg, version) &&
      (!ledger ||
        ledger.entries.some(
          entry =>
            entry.path === filename &&
            entry.selector === selector &&
            entry.value === value,
        ))
    ) {
      selectors.set(selector, name)
    } else {
      existing.add(name)
    }
  }
  for (const [selector, name] of selectors) {
    const pkg = catalog.get(name)
    const previous = saved[selector]
    const version = pnpm ? selector.slice(name.length + 1) : undefined
    if (
      !pkg ||
      existing.has(name) ||
      (pnpm && !acceptsUpstreamVersion(pkg, version)) ||
      (production &&
        !production.versions.has(selector) &&
        !(
          typeof previous === 'string' &&
          production.archives.has(previous.slice('file:./'.length))
        ))
    ) {
      continue
    }
    const spec = `file:./${vendorPath(pkg)}`
    additions[selector] = spec
    plan.select(
      pkg,
      filename,
      workspace ? 'overrides' : field,
      selector,
      typeof previous === 'string' ? previous : undefined,
      spec,
    )
  }
  const files: OptimizationFile[] = []
  const ledgerFile =
    workspace && ledger
      ? planLedgerUpdate(ledger, plan.changes, workspace.originalOverrides)
      : undefined
  if (!plan.changes.length) {
    return { files, ledgerFile }
  }
  if (workspace) {
    const after = renderPnpmWorkspaceOverrides(workspace, {
      ...workspace.overrides,
      ...additions,
    })
    if (after !== undefined) {
      files.push({
        filename: workspace.filename,
        before: workspace.source,
        after,
      })
    }
  } else {
    writeManifestOverrides(editor, field, { ...saved, ...additions })
    files.push({
      filename: path.join(env.pkgPath, PACKAGE_JSON),
      before: editor.source,
      after: editor.serialize(),
    })
  }
  return { files, ledgerFile }
}

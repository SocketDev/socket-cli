import { existsSync } from 'node:fs'

import { loadAll } from 'js-yaml'
import semver from 'semver'

import { readFileUtf8 } from './fs.mts'
import { isRecord } from './objects.mts'
import { idToNpmPurl } from './spec.mts'
import { stripBom } from './strings.mts'

import type { LockfileObject, PackageSnapshot } from '@pnpm/lockfile.types'
import type { SemVer } from 'semver'

export function extractOverridesFromPnpmLockSrc(lockfileContent: any): string {
  let match
  if (typeof lockfileContent === 'string') {
    match = /^overrides:(?:\r?\n {2}.+)+(?:\r?\n)*/m.exec(lockfileContent)?.[0]
  }
  return match ?? ''
}

export async function extractPurlsFromPnpmLockfile(
  lockfile: LockfileObject,
  onUnscanned?: (() => void) | undefined,
): Promise<string[]> {
  const packages = lockfile?.packages ?? {}
  const seen = new Set<string>()
  const visit = (pkgPath: string) => {
    if (seen.has(pkgPath)) {
      return
    }
    const pkg = (packages as any)[pkgPath] as PackageSnapshot
    if (!pkg) {
      return
    }
    seen.add(pkgPath)
    const deps: { [name: string]: string } = {
      __proto__: null,
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...(pkg as any).devDependencies,
    }
    for (const depName in deps) {
      const ref = deps[depName]!
      const subKey = isPnpmDepPath(ref) ? ref : `/${depName}@${ref}`
      visit(subKey)
    }
  }
  for (const pkgPath of Object.keys(packages)) {
    visit(pkgPath)
  }
  const purls: string[] = []
  for (const key of seen) {
    const id = stripPnpmPeerSuffixFromDepPath(stripLeadingPnpmDepPathSlash(key))
    // Lockfile keys can also hold local paths and signed download URLs.
    if (/^(?:@[\w.~-]+\/)?[\w.~-]+(?:@[\w.+~-]+)?$/.test(id)) {
      purls.push(idToNpmPurl(id))
    } else {
      onUnscanned?.()
    }
  }
  return purls
}

function stripPnpmPeerSuffixFromDepPath(depPath: string): string {
  // Modern pnpm paths use name@version; older lockfiles used name/version.
  // Peer suffix delimiters belong to the version component, since npm names
  // themselves may contain underscores.
  const scoped = depPath.startsWith('@')
  const nameSlash = scoped ? depPath.indexOf('/') : -1
  const atIndex = scoped
    ? depPath.indexOf('@', nameSlash + 1)
    : depPath.indexOf('@')
  const legacySlash = scoped
    ? depPath.indexOf('/', nameSlash + 1)
    : depPath.indexOf('/')
  if (atIndex !== -1 && (legacySlash === -1 || atIndex < legacySlash)) {
    return `${depPath.slice(0, atIndex + 1)}${stripPnpmPeerSuffix(depPath.slice(atIndex + 1))}`
  }

  // Legacy pnpm v5 paths use name/version, including /@scope/name/version.
  const versionSlash = legacySlash
  if (versionSlash !== -1) {
    const name = depPath.slice(0, versionSlash)
    const version = stripPnpmPeerSuffix(depPath.slice(versionSlash + 1))
    if (semver.valid(version)) {
      return `${name}@${version}`
    }
  }

  // Some lockfiles contain package IDs without versions; leave those intact.
  return depPath
}

export function isPnpmDepPath(maybeDepPath: string): boolean {
  return maybeDepPath.length > 0 && maybeDepPath.charCodeAt(0) === 47 /*'/'*/
}

export function parsePnpmLockfile(
  lockfileContent: unknown,
): LockfileObject | null {
  let result
  if (typeof lockfileContent === 'string') {
    try {
      const documents = loadAll(stripBom(lockfileContent)).filter(isRecord)
      // pnpm 12 places package-manager metadata before the project graph.
      result =
        documents.find(
          doc =>
            !Object.values(doc['importers'] ?? {}).some(
              importer =>
                isRecord(importer) &&
                ('packageManagerDependencies' in importer ||
                  'configDependencies' in importer),
            ),
        ) ?? documents.at(-1)
    } catch {}
  }
  return isRecord(result) ? (result as unknown as LockfileObject) : null
}

export function parsePnpmLockfileVersion(version: unknown): SemVer | undefined {
  try {
    return semver.coerce(version as string) ?? undefined
  } catch {}
  return undefined
}

export async function readPnpmLockfile(
  lockfilePath: string,
): Promise<string | undefined> {
  return existsSync(lockfilePath) ? await readFileUtf8(lockfilePath) : undefined
}

export function stripLeadingPnpmDepPathSlash(depPath: string): string {
  return isPnpmDepPath(depPath) ? depPath.slice(1) : depPath
}

export function stripPnpmPeerSuffix(depPath: string): string {
  const parenIndex = depPath.indexOf('(')
  const index = parenIndex === -1 ? depPath.indexOf('_') : parenIndex
  return index === -1 ? depPath : depPath.slice(0, index)
}

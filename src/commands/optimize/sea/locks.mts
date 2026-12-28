import path from 'node:path'

import { VENDOR_DIR, vendorPath } from './catalog.mts'
import { acceptsUpstreamVersion } from '../../../sea/paths/overrides.mts'
import { safeNpa } from '../../../utils/npm-package-arg.mts'
import { isRecord } from '../../../utils/objects.mts'
import { parseUrl } from '../../../utils/url.mts'

import type { Selection } from './catalog.mts'

type LockEntry = Record<string, unknown>

export function explicitNpmSources(packages: LockEntry, plan: Selection) {
  const explicit = new Set<string>()
  const registrySpecs = new Map<string, boolean>()
  for (const location of Object.keys(packages)) {
    const entry = packages[location]
    if (!isRecord(entry)) {
      continue
    }
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      const dependencies = entry[field]
      if (!isRecord(dependencies)) {
        continue
      }
      for (const name of Object.keys(dependencies)) {
        const spec = dependencies[name]
        if (!plan.catalog.has(name) || typeof spec !== 'string') {
          continue
        }
        const input = `${name}@${spec}`
        let registry = registrySpecs.get(input)
        if (registry === undefined) {
          const parsed = safeNpa(input)
          registry = Boolean(parsed?.registry && parsed.type !== 'alias')
          registrySpecs.set(input, registry)
        }
        if (registry) {
          continue
        }
        // A URL can point to the exact tarball the registry would pick.
        // Follow the recorded edge to distinguish that user choice.
        let parent = location || '.'
        while (true) {
          const key = path.posix.join(parent, 'node_modules', name)
          if (Object.hasOwn(packages, key)) {
            explicit.add(key)
            break
          }
          const next = path.posix.dirname(parent)
          if (next === parent) {
            break
          }
          parent = next
        }
      }
    }
  }
  return explicit
}

// Keep the upstream version as the range match. The archive contains a
// different package, so do not carry over the original install hooks or edges.
export function rewriteNpmLock(
  source: string,
  filename: string,
  plan: Selection,
  prod: boolean,
) {
  const lock = JSON.parse(source)
  if (!isRecord(lock.packages) || ![2, 3].includes(lock.lockfileVersion)) {
    throw new Error(
      'Use npm to create a v2 or v3 lockfile, then run socket optimize again.',
    )
  }
  let explicitSources: Set<string> | undefined
  const selected = new Set<string>()
  let changed = false
  const rewrite = (
    entry: LockEntry,
    name: string,
    selector: string,
    legacy = false,
  ) => {
    const pkg = plan.catalog.get(name)
    if (
      !pkg ||
      entry['link'] ||
      entry['inBundle'] ||
      (prod && entry['dev']) ||
      (!legacy && !acceptsUpstreamVersion(pkg, entry['version'])) ||
      (entry['name'] && entry['name'] !== name)
    ) {
      return
    }
    const before = entry['resolved']
    const after = `file:${vendorPath(pkg)}`
    if (
      typeof before !== 'string' ||
      (!before.startsWith(`file:${VENDOR_DIR}/`) && !isRegistry(before, name))
    ) {
      return
    }
    if (!legacy) {
      // Inspect dependency edges only when a package is eligible for rewriting.
      explicitSources ??= explicitNpmSources(lock.packages, plan)
      if (explicitSources.has(selector)) {
        return
      }
      selected.add(selector)
    }
    plan.select(
      pkg,
      filename,
      'resolved',
      selector,
      before,
      after,
      String(entry['integrity'] ?? ''),
    )
    if (before === after && entry['integrity'] === pkg.integrity) {
      return
    }
    entry['resolved'] = after
    entry['integrity'] = pkg.integrity
    if (legacy) {
      delete entry['requires']
    } else {
      for (const field of [
        'dependencies',
        'optionalDependencies',
        'peerDependencies',
        'peerDependenciesMeta',
        'hasInstallScript',
        'bin',
        'engines',
        'funding',
        'deprecated',
        'bundleDependencies',
      ]) {
        delete entry[field]
      }
      entry['license'] = pkg.license
      if (pkg.bin) {
        entry['bin'] = pkg.bin
      }
    }
    changed = true
  }
  for (const key of Object.keys(lock.packages)) {
    const entry = lock.packages[key]
    const name = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/u.exec(key)?.[1]
    if (name && isRecord(entry)) {
      rewrite(entry, name, key)
    }
  }
  // npm v2 mirrors the package tree for older npm clients.
  const visit = (deps: unknown, parent: string) => {
    if (!isRecord(deps)) {
      return
    }
    for (const name of Object.keys(deps)) {
      const entry = deps[name]
      if (!isRecord(entry)) {
        continue
      }
      const key = `${parent}node_modules/${name}`
      if (selected.has(key)) {
        rewrite(entry, name, `dependencies.${key}`, true)
      }
      visit(entry['dependencies'], `${key}/`)
    }
  }
  if (lock.lockfileVersion === 2 && selected.size) {
    visit(lock.dependencies, '')
  }
  if (!changed) {
    return source
  }
  const indent =
    /\n([ \t]+)"/u.exec(source)?.[1] ?? (source.includes('\n') ? '  ' : '')
  const result =
    JSON.stringify(lock, null, indent) + (source.endsWith('\n') ? '\n' : '')
  return source.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result
}

export function isRegistry(url: string, name: string) {
  const parsed = parseUrl(url)
  return (
    parsed?.protocol === 'https:' &&
    parsed.pathname.includes(`/${name}/-/`) &&
    parsed.pathname.endsWith('.tgz')
  )
}

export function rewriteClassicLock(source: string, plan: Selection) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const blocks = source.split(/(?=^[^\s#].*:\r?$)/mu)
  return blocks
    .map(block => {
      const end = block.indexOf(eol)
      const head = end === -1 ? block : block.slice(0, end)
      const name = /^"?((?:@[^/]+\/)?[^@"]+)@/u.exec(head)?.[1]
      if (!name || !head.endsWith(':')) {
        return block
      }
      const pkg = plan.catalog.get(name)
      if (!pkg) {
        return block
      }
      const lines = block.split(eol)
      const version = lines
        .find(line => line.startsWith('  version '))
        ?.match(/^ {2}version "?([^"\s]+)/u)?.[1]
      const [, before, resolvedNote = ''] =
        lines
          .find(line => line.startsWith('  resolved '))
          ?.match(/^ {2}resolved "([^"]+)"(.*)$/u) ?? []
      if (
        !version ||
        !acceptsUpstreamVersion(pkg, version) ||
        (plan.production &&
          !plan.production.versions.has(`${name}@${version}`)) ||
        !before ||
        (!isRegistry(before, name) &&
          !before.startsWith(`file:./${VENDOR_DIR}/`))
      ) {
        return block
      }
      const descriptors = head
        .slice(0, -1)
        .match(/"(?:[^"\\]|\\.)*"|[^",\s]+/gu)
      if (
        !descriptors?.length ||
        !descriptors.every(descriptor => {
          const spec = safeNpa(
            descriptor.startsWith('"') ? descriptor.slice(1, -1) : descriptor,
          )
          return spec?.name === name && spec.registry && spec.type !== 'alias'
        })
      ) {
        return block
      }
      const after = `file:./${vendorPath(pkg)}#${pkg.sha1}`
      const integrityLine = lines.find(line => line.startsWith('  integrity '))
      const [, integrity = '', integrityNote = ''] =
        integrityLine?.match(/^ {2}integrity (\S+)(.*)$/u) ?? []
      plan.select(
        pkg,
        'yarn.lock',
        'resolved',
        head.slice(0, -1),
        before,
        after,
        integrity,
      )
      if (before === after && integrity === pkg.integrity) {
        return block
      }
      let inDependencies = false
      return lines
        .flatMap(line => {
          if (line.startsWith('  resolved ')) {
            const resolved = `  resolved "${after}"${resolvedNote}`
            return integrityLine
              ? [resolved]
              : [resolved, `  integrity ${pkg.integrity}`]
          }
          if (line.startsWith('  integrity ')) {
            return [`  integrity ${pkg.integrity}${integrityNote}`]
          }
          if (/^ {2}(?:optionalDependencies|dependencies):$/u.test(line)) {
            inDependencies = true
            return []
          }
          if (!line.trim() || line.trimStart().startsWith('#')) {
            return [line]
          }
          if (inDependencies && line.startsWith('    ')) {
            return []
          }
          inDependencies = false
          return [line]
        })
        .join(eol)
    })
    .join('')
}

// Bun's text lock stores a single compact tuple per package. Leave the
// workspace declarations and all other JSONC (including comments) intact.
export function rewriteBunLock(source: string, plan: Selection) {
  const lines = source.split('\n')
  const start = lines.findIndex(line => /^ {2}"packages": \{\s*$/u.test(line))
  if (start < 0) {
    throw new Error('Use a text bun.lock with a packages section.')
  }
  let changed = false
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (/^ {2}\}/u.test(line)) {
      break
    }
    const selector = /^ {4}"([^"]+)": /u.exec(line)?.[1]
    if (!selector) {
      continue
    }
    const slash = selector.lastIndexOf('/')
    // Match possible unscoped or scoped suffixes before parsing tuple JSON.
    if (
      !plan.catalog.has(selector.slice(slash + 1)) &&
      (slash < 1 ||
        !plan.catalog.has(
          selector.slice(selector.lastIndexOf('/', slash - 1) + 1),
        ))
    ) {
      continue
    }
    const match =
      /^( {4}"([^"]+)": )(\[.*?\])([ \t]*,?[ \t]*(?:\/\/[^\r]*)?\r?)$/u.exec(
        line,
      )
    if (!match) {
      continue
    }
    let tuple: unknown[]
    try {
      // Bun accepts trailing commas inside arrays and objects.
      tuple = JSON.parse(
        match[3]!.replace(/"(?:[^"\\]|\\.)*"|,(?=[ \t]*[\]}])/gu, token =>
          token === ',' ? '' : token,
        ),
      )
    } catch {
      continue
    }
    const spec = tuple[0]
    if (typeof spec !== 'string') {
      continue
    }
    const at = spec.lastIndexOf('@')
    const name = spec.slice(0, at)
    const pkg = plan.catalog.get(name)
    if (!pkg || (selector !== name && !selector.endsWith(`/${name}`))) {
      continue
    }
    const version = spec.slice(at + 1)
    const local = version.startsWith(`${VENDOR_DIR}/`)
    const after = `${name}@${vendorPath(pkg)}`
    const metadata = tuple[local ? 1 : 2]
    const integrity = tuple[local ? 2 : 3]
    if (
      !isRecord(metadata) ||
      metadata['bundled'] ||
      !(
        // Bun's local tuple drops the original version. A changed range
        // cannot be checked against a previously selected archive.
        (
          (local && (!pkg.upstreamCompatRange || spec === after)) ||
          (tuple.length === 4 &&
            typeof tuple[1] === 'string' &&
            safeNpa(spec)?.type === 'version' &&
            acceptsUpstreamVersion(pkg, version) &&
            typeof integrity === 'string')
        )
      )
    ) {
      continue
    }
    plan.select(
      pkg,
      'bun.lock',
      'packages',
      selector,
      spec,
      after,
      String(integrity ?? ''),
    )
    if (spec === after && integrity === pkg.integrity) {
      continue
    }
    changed = true
    lines[i] =
      `${match[1]}["${after}", ${JSON.stringify(pkg.bin ? { bin: pkg.bin } : {})}, "${pkg.integrity}"]${match[4]}`
  }
  return changed ? lines.join('\n') : source
}

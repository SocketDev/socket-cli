import path from 'node:path'

import { VENDOR_DIR, vendorPath } from './catalog.mts'
import { acceptsUpstreamVersion } from '../../../sea/paths/overrides.mts'
import { safeNpa } from '../../../utils/npm-package-arg.mts'
import { isRecord } from '../../../utils/objects.mts'

import type { Selection } from './catalog.mts'

type LockEntry = Record<string, unknown>

export function explicitNpmSources(packages: LockEntry, plan: Selection) {
  const explicit = new Set<string>()
  for (const [location, entry] of Object.entries(packages)) {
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
      for (const [name, spec] of Object.entries(dependencies)) {
        if (!plan.catalog.has(name) || typeof spec !== 'string') {
          continue
        }
        const parsed = safeNpa(`${name}@${spec}`)
        if (parsed?.registry && parsed.type !== 'alias') {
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
  const explicitSources = explicitNpmSources(lock.packages, plan)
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
  for (const [key, entry] of Object.entries(lock.packages)) {
    const name = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/u.exec(key)?.[1]
    if (name && isRecord(entry) && !explicitSources.has(key)) {
      rewrite(entry, name, key)
    }
  }
  // npm v2 mirrors the package tree for older npm clients.
  const visit = (deps: unknown, parent: string) => {
    if (!isRecord(deps)) {
      return
    }
    for (const [name, entry] of Object.entries(deps)) {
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
  if (lock.lockfileVersion === 2) {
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
  if (!URL.canParse(url)) {
    return false
  }
  const { pathname, protocol } = new URL(url)
  return (
    protocol === 'https:' &&
    pathname.includes(`/${name}/-/`) &&
    pathname.endsWith('.tgz')
  )
}

export function rewriteClassicLock(source: string, plan: Selection) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const blocks = source.split(/(?=^[^\s#].*:\r?$)/mu)
  return blocks
    .map(block => {
      const lines = block.split(eol)
      const head = lines[0]!
      const name = /^"?((?:@[^/]+\/)?[^@"]+)@/u.exec(head)?.[1]
      if (!name || !head.endsWith(':')) {
        return block
      }
      const pkg = plan.catalog.get(name)
      const version = lines
        .find(line => line.startsWith('  version '))
        ?.match(/^ {2}version "?([^"\s]+)/u)?.[1]
      const [, before, resolvedNote = ''] =
        lines
          .find(line => line.startsWith('  resolved '))
          ?.match(/^ {2}resolved "([^"]+)"(.*)$/u) ?? []
      if (
        !pkg ||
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
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (/^ {2}\}/u.test(line)) {
      break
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
    const selector = match[2]!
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
    lines[i] =
      `${match[1]}["${after}", ${JSON.stringify(pkg.bin ? { bin: pkg.bin } : {})}, "${pkg.integrity}"]${match[4]}`
  }
  return lines.join('\n')
}

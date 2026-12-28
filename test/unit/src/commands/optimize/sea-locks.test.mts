import { expect, it } from 'vitest'

import {
  selection,
  vendorPath,
} from '../../../../../src/commands/optimize/sea/catalog.mts'
import {
  rewriteBunLock,
  rewriteClassicLock,
  rewriteNpmLock,
} from '../../../../../src/commands/optimize/sea/locks.mts'

const pkg = {
  name: 'hasown',
  file: 'hasown-1.0.0-0123456789abcdef0123.tgz',
  version: '1.0.0',
  license: 'MIT',
  integrity: 'sha512-built-in',
  sha1: 'built-in-sha1',
}

const url = 'https://registry.npmjs.org/hasown/-/hasown-2.0.2.tgz'
const upstream = {
  version: '2.0.2',
  resolved: url,
  integrity: 'sha512-upstream',
}
const local = vendorPath(pkg)
const makePlan = (replacement = pkg) =>
  selection(new Map([[replacement.name, replacement]]))

it('preserves a URL dependency and rewrites an independent registry copy', () => {
  const plan = makePlan()
  const registryCopy = 'node_modules/other/node_modules/hasown'
  const source = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      'apps/app': { dependencies: { consumer: '1.0.0' } },
      'apps/app/node_modules/consumer': { dependencies: { hasown: url } },
      'apps/app/node_modules/hasown': upstream,
      'node_modules/other': { dependencies: { hasown: '2.0.2' } },
      [registryCopy]: upstream,
    },
  })
  const output = JSON.parse(
    rewriteNpmLock(source, 'package-lock.json', plan, false),
  )
  expect(output.packages['apps/app/node_modules/hasown']).toEqual(upstream)
  expect(output.packages[registryCopy].resolved).toBe('file:' + local)
  expect(plan.changes).toMatchObject([{ selector: registryCopy }])
})

it('uses the modern npm lock table to decide what to rewrite in the legacy table', () => {
  const source = JSON.stringify({
    lockfileVersion: 2,
    packages: { 'node_modules/hasown': { ...upstream, dev: true } },
    dependencies: { hasown: upstream },
  })
  expect(rewriteNpmLock(source, 'package-lock.json', makePlan(), true)).toBe(
    source,
  )
})

it('keeps devOptional packages eligible because npm production installs include optional dependencies', () => {
  const entry = { ...upstream, devOptional: true }
  const source = JSON.stringify({
    lockfileVersion: 2,
    packages: { 'node_modules/hasown': entry },
    dependencies: { hasown: entry },
  })
  const output = JSON.parse(
    rewriteNpmLock(source, 'package-lock.json', makePlan(), true),
  )
  expect(output.packages['node_modules/hasown']).toMatchObject({
    devOptional: true,
    resolved: 'file:' + local,
  })
  expect(output.dependencies.hasown).toMatchObject({
    devOptional: true,
    resolved: 'file:' + local,
  })
})

it('preserves Yarn comments and checks every descriptor before replacing a package', () => {
  const explicit = '"hasown@' + url + '"'
  const original = [
    '# yarn lockfile v1',
    '',
    '"hasown@^2.0.0", hasown@2.0.2:',
    '  # Kept inside the entry.',
    '  version "2.0.2"',
    '  resolved "' + url + '" # Keep this URL note.',
    '  integrity sha512-upstream # Keep this digest note.',
    '  dependencies:',
    '    old "^1"',
    '  optionalDependencies:',
    '    old-optional "^1"',
    '',
    '# Kept between entries.',
    'hasown@^2.0.1, ' + explicit + ':',
    '  version "2.0.2"',
    '  resolved "' + url + '"',
    '',
  ].join('\n')
  const output = rewriteClassicLock(original, makePlan())
  expect(output).toBe(
    original.replace(
      [
        '  resolved "' + url + '" # Keep this URL note.',
        '  integrity sha512-upstream # Keep this digest note.',
        '  dependencies:',
        '    old "^1"',
        '  optionalDependencies:',
        '    old-optional "^1"',
      ].join('\n'),
      [
        '  resolved "file:./' +
          local +
          '#' +
          pkg.sha1 +
          '" # Keep this URL note.',
        '  integrity ' + pkg.integrity + ' # Keep this digest note.',
      ].join('\n'),
    ),
  )
  expect(rewriteClassicLock(output, makePlan())).toBe(output)
})

it('accepts Bun trailing commas and leaves bundled entries and comments alone', () => {
  const original = [
    '{',
    '  "packages": {',
    '    "hasown": ["hasown@2.0.2", "", {}, "sha512-upstream",], // comment',
    '    "bundler/hasown": ["hasown@2.0.2", "", {"bundled": true,}, "sha512-upstream"],',
    '  }',
    '}',
  ].join('\n')
  const output = rewriteBunLock(original, makePlan())
  expect(output).toBe(
    original.replace(
      '["hasown@2.0.2", "", {}, "sha512-upstream",]',
      '["hasown@' + local + '", {}, "' + pkg.integrity + '"]',
    ),
  )
  expect(rewriteBunLock(output, makePlan())).toBe(output)
})

it('only rewrites Yarn Classic versions in the production graph', () => {
  const dev = [
    'hasown@2.0.1:',
    '  version "2.0.1"',
    '  resolved "' + url.replace('2.0.2', '2.0.1') + '"',
  ].join('\n')
  const prod = [
    'hasown@2.0.2:',
    '  version "2.0.2"',
    '  resolved "' + url + '"',
  ].join('\n')
  const plan = selection(new Map([[pkg.name, pkg]]), {
    versions: new Set(['hasown@2.0.2']),
    archives: new Set(),
  })
  const output = rewriteClassicLock(dev + '\n\n' + prod + '\n', plan)
  expect(output).toContain(dev)
  expect(output).toContain(local)
  expect(plan.changes).toMatchObject([{ selector: 'hasown@2.0.2' }])
})

it('reports the original Bun integrity when an existing local entry needs repair', () => {
  const plan = makePlan()
  const original = [
    '{',
    '  "packages": {',
    '    "hasown": ["hasown@' + local + '", {}, "sha512-old"],',
    '  }',
    '}',
  ].join('\n')
  expect(rewriteBunLock(original, plan)).toBe(
    original.replace('sha512-old', pkg.integrity),
  )
  expect(plan.changes).toMatchObject([
    { field: 'integrity', before: 'sha512-old', after: pkg.integrity },
  ])
})

it('leaves upstream versions outside the supported range alone in every lock format', () => {
  const restricted = { ...pkg, upstreamCompatRange: '^1' }
  const npm = JSON.stringify({
    lockfileVersion: 2,
    packages: { 'node_modules/hasown': upstream },
    dependencies: { hasown: upstream },
  })
  const classic = [
    'hasown@2.0.2:',
    '  version "2.0.2"',
    `  resolved "${url}"`,
    '',
  ].join('\n')
  const bun = [
    '{',
    '  "packages": {',
    '    "hasown": ["hasown@2.0.2", "", {}, "sha512-upstream"],',
    '  }',
    '}',
  ].join('\n')
  expect(
    rewriteNpmLock(npm, 'package-lock.json', makePlan(restricted), false),
  ).toBe(npm)
  expect(rewriteClassicLock(classic, makePlan(restricted))).toBe(classic)
  expect(rewriteBunLock(bun, makePlan(restricted))).toBe(bun)
  const compatible = { ...restricted, upstreamCompatRange: '^2' }
  expect(
    rewriteNpmLock(npm, 'package-lock.json', makePlan(compatible), false),
  ).toContain(local)
  expect(rewriteClassicLock(classic, makePlan(compatible))).toContain(local)
  expect(rewriteBunLock(bun, makePlan(compatible))).toContain(local)
})

it('does not change a range-limited Bun archive without its original version', () => {
  const original = [
    '{',
    '  "packages": {',
    `    "hasown": ["hasown@${local}", {}, "${pkg.integrity}"],`,
    '  }',
    '}',
  ].join('\n')
  const restricted = { ...pkg, upstreamCompatRange: '^2' }
  const plan = makePlan(restricted)
  expect(rewriteBunLock(original, plan)).toBe(original)
  expect(plan.selected.has(restricted)).toBe(true)
  const updated = makePlan({
    ...restricted,
    file: 'hasown-2.0.0-0123456789abcdef0123.tgz',
  })
  expect(rewriteBunLock(original, updated)).toBe(original)
  expect(updated.selected.size).toBe(0)
})

it('keeps an aliased source explicit even if its tarball URL looks like a registry package', () => {
  const plan = makePlan()
  const source =
    JSON.stringify(
      {
        lockfileVersion: 2,
        packages: {
          '': { optionalDependencies: { hasown: 'npm:alias-name@2.0.2' } },
          'node_modules/hasown': upstream,
          'node_modules/another/node_modules/hasown': upstream,
          'node_modules/placeholder': null,
        },
        dependencies: {
          another: { dependencies: { hasown: upstream, placeholder: null } },
          hasown: upstream,
        },
      },
      null,
      2,
    ).replaceAll('\n', '\r\n') + '\r\n'
  const output = rewriteNpmLock(source, 'package-lock.json', plan, false)
  const data = JSON.parse(output)
  expect(data.packages['node_modules/hasown']).toEqual(upstream)
  expect(data.dependencies.hasown).toEqual(upstream)
  expect(data.dependencies.another.dependencies.hasown).toMatchObject({
    resolved: 'file:' + local,
  })
  expect(output.endsWith('\r\n')).toBe(true)
  expect(output.replaceAll('\r\n', '')).not.toContain('\n')
})

it('finds a scoped Bun package within a nested selector', () => {
  const name = '@scope/pkg'
  const scoped = { ...pkg, name }
  const original = [
    '{',
    '  "packages": {',
    '    "parent/@scope/pkg": ["@scope/pkg@2.0.2", "", {}, "sha512-upstream"],',
    '    "parent/pkg-alias": ["@scope/pkg@2.0.2", "", {}, "sha512-upstream"],',
    '  },',
    '}',
  ].join('\n')
  const output = rewriteBunLock(original, selection(new Map([[name, scoped]])))
  expect(output).toBe(
    original.replace(
      '["@scope/pkg@2.0.2", "", {}, "sha512-upstream"]',
      '["@scope/pkg@' +
        vendorPath(scoped) +
        '", {}, "' +
        scoped.integrity +
        '"]',
    ),
  )
})

it('preserves unrecognized Bun tuples while rewriting a valid adjacent entry', () => {
  const original = [
    '{',
    '  "packages": {',
    '    "bad/hasown": [invalid],',
    '    "missing/hasown": [null, "", {}, "sha512-untouched"],',
    '    "alias": ["hasown@2.0.2", "", {}, "sha512-untouched"],',
    '    "hasown": ["hasown@2.0.2", "", {}, "sha512-upstream"],',
    '  },',
    '  "other": {',
    '    "hasown": ["hasown@2.0.2", "", {}, "sha512-untouched"],',
    '  },',
    '}',
  ].join('\n')
  const plan = makePlan()
  const output = rewriteBunLock(original, plan)
  expect(output).toBe(
    original.replace(
      '["hasown@2.0.2", "", {}, "sha512-upstream"]',
      '["hasown@' + local + '", {}, "' + pkg.integrity + '"]',
    ),
  )
  expect(plan.changes).toMatchObject([{ selector: 'hasown' }])
  expect(() => rewriteBunLock('{}', plan)).toThrow('with a packages section')
})

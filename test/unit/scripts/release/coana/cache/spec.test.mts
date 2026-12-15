import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

import { expect, it } from 'vitest'

import { bumpCoanaRelease } from '../../../../../../scripts/release/coana/bump.mts'
import {
  buildCacheCli,
  copyCoanaCache,
} from '../../../../../../scripts/release/coana/cache/build.mts'
import { parseCacheSpec } from '../../../../../../scripts/release/coana/cache/spec.mts'
import {
  parseMetadata,
  parseReleasePin,
} from '../../../../../../scripts/release/coana/inputs.mts'
import {
  BASE_METADATA,
  CACHE,
  METADATA,
  NEW_VERSION,
  OLD_VERSION,
  fixture,
} from '../../../../../../scripts/test/coana/release.mts'

const repo = path.resolve(import.meta.dirname, '../../../../../..')
const source = readFileSync(path.join(repo, CACHE), 'utf8')
const location = { env: ['XDG_CACHE_HOME'], homePath: '.cache' }
const spec = {
  format: 1,
  locations: {
    default: location,
    linux: location,
    darwin: location,
    win32: location,
  },
  root: 'socket/coana/v%FORMAT%',
  objects: 'objects',
  lookup: 'versions/%VERSION%/%COMPONENT%',
}
const pin = { ...BASE_METADATA, version: NEW_VERSION }
function manifest(cache: unknown) {
  return JSON.stringify({
    schemaVersion: 1,
    version: pin.version,
    components: { cli: { sha256: pin.sha256, size: pin.size } },
    cache,
  })
}

it('keeps the original standalone cache CLI for older releases', () => {
  expect(buildCacheCli(source, parseReleasePin(manifest(undefined)))).toBe(
    source,
  )
})

it('uses the pinned layout for both install and lookup, with legacy paths for other versions', async () => {
  const { commitBase, root } = fixture()
  commitBase()
  const cache = {
    ...spec,
    root: 'coana/format-%FORMAT%/custom',
    objects: 'data',
    lookup: 'refs/%COMPONENT%/by-version/%VERSION%',
  }
  await bumpCoanaRelease({ root, release: manifest(cache) })
  const metadata = JSON.parse(readFileSync(path.join(root, METADATA), 'utf8'))
    .socket.build.dependencies.coana
  expect(metadata).toEqual({ ...pin, cache })
  const script = path.join(root, 'cache.mjs')
  writeFileSync(script, buildCacheCli(source, metadata))
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        XDG_CACHE_HOME: root,
        HOME: root,
        USERPROFILE: root,
      },
    }).trim()
  for (const [version, dir] of [
    [NEW_VERSION, 'coana/format-1/custom/data'],
    [OLD_VERSION, 'socket/coana/v1/objects'],
  ] as const) {
    const extracted = path.join(root, 'extracted')
    mkdirSync(extracted)
    writeFileSync(path.join(extracted, 'cli-wrapper.mjs'), 'ok')
    expect(run('install', version, 'cli', pin.sha256, extracted)).toBe(
      path.join(root, dir, pin.sha256),
    )
  }
  const index = path.join(
    root,
    'coana/format-1/custom/refs/cli/by-version',
    NEW_VERSION,
  )
  utimesSync(index, 1, 1)
  expect(run('lookup', NEW_VERSION, 'cli')).toBe(
    path.join(root, 'coana/format-1/custom/data', pin.sha256),
  )
  expect(statSync(index).mtimeMs).toBeGreaterThan(1000)
  expect(run('lookup', OLD_VERSION, 'cli')).toBe(
    path.join(root, 'socket/coana/v1/objects', pin.sha256),
  )
})

it('rejects unsupported or unsafe rules at bump and build time', () => {
  for (const cache of [
    null,
    { ...spec, format: 2 },
    { ...spec, lockTiming: { pollMs: 1000 } },
    {
      ...spec,
      locations: {
        ...spec.locations,
        linux: { ...spec.locations.linux, extra: true },
      },
    },
    {
      ...spec,
      locations: {
        ...spec.locations,
        win32: { env: ['LOCALAPPDATA', 'LOCALAPPDATA'], homePath: '.cache' },
      },
    },
    { ...spec, objects: '../escape' },
    { ...spec, root: 'socket/%VERSION%/v%FORMAT%' },
    { ...spec, root: 'socket/con.%FORMAT%/other' },
    { ...spec, root: '../cache/v%FORMAT%' },
    { ...spec, root: 'C:/cache/v%FORMAT%' },
    { ...spec, lookup: 'versions/%VERSION%' },
    { ...spec, lookup: 'versions/%VERSION%/%COMPONENT%/%VERSION%' },
    { ...spec, lookup: '%VERSION%/versions/%COMPONENT%' },
    { ...spec, lookup: 'versions/%VERSION%/%UNKNOWN%/%COMPONENT%' },
    { ...spec, lookup: 'versions/../%VERSION%/%COMPONENT%' },
    { ...spec, lookup: 'objects/%VERSION%/%COMPONENT%' },
    { ...spec, abandonedMs: 3600000 },
    { ...spec, keys: { version: '.*' } },
    {
      ...spec,
      locations: {
        ...spec.locations,
        linux: { env: ['PATH'], homePath: '.cache' },
      },
    },
  ]) {
    expect(() => parseReleasePin(manifest(cache))).toThrow('cache')
    expect(() => parseMetadata({ ...pin, cache }, METADATA)).toThrow('cache')
    expect(() => buildCacheCli(source, { ...pin, cache })).toThrow('cache')
  }
})

it('does not change the pin if cache rules fail validation', async () => {
  const { commitBase, root } = fixture()
  commitBase()
  const before = readFileSync(path.join(root, METADATA))
  await expect(
    bumpCoanaRelease({
      root,
      release: manifest({ ...spec, root: '../escape' }),
    }),
  ).rejects.toThrow('cache')
  expect(readFileSync(path.join(root, METADATA))).toEqual(before)
})

it('uses the home path when the pin disables environment lookup', () => {
  const { root } = fixture()
  const cache = structuredClone(spec)
  for (const platform of ['default', 'linux', 'darwin', 'win32'] as const) {
    cache.locations[platform] = { env: [], homePath: 'Library/Caches' }
  }
  const script = path.join(root, 'cache.mjs')
  writeFileSync(script, buildCacheCli(source, { ...pin, cache }))
  const extracted = path.join(root, 'source')
  mkdirSync(extracted)
  writeFileSync(path.join(extracted, 'cli-wrapper.mjs'), 'ok')
  const result = execFileSync(
    process.execPath,
    [script, 'install', NEW_VERSION, 'cli', pin.sha256, extracted],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: root,
        USERPROFILE: root,
        XDG_CACHE_HOME: path.join(root, 'unused'),
      },
    },
  )
  expect(result.trim()).toBe(
    path.join(root, 'Library/Caches/socket/coana/v1/objects', pin.sha256),
  )
})

it('rejects cache rules that do not match the schema', () => {
  for (const invalid of [null, [], 42, '{}', { format: 1 }]) {
    expect(() => parseCacheSpec(invalid)).toThrow('protocol')
  }
})

it('keeps paths portable and allows case in home paths only', () => {
  for (const invalid of [
    'Library/Caches',
    'a//b',
    'a/../b',
    'con.txt',
    '/tmp',
    'a\\b',
  ]) {
    expect(() => parseCacheSpec({ ...spec, objects: invalid })).toThrow('path')
  }
})

it('limits local app data to Windows and keeps the fallback order', () => {
  const location = {
    env: ['LOCALAPPDATA', 'XDG_CACHE_HOME'],
    homePath: '.cache',
  }
  const windows = { ...spec.locations, win32: location }
  expect(
    parseCacheSpec({ ...spec, locations: windows }).locations.win32,
  ).toEqual(location)
  expect(() =>
    parseCacheSpec({
      ...spec,
      locations: { ...windows, linux: location },
    }),
  ).toThrow('protocol')
})

it('checks the full protocol before embedding settings', () => {
  expect(parseCacheSpec(spec)).toEqual(spec)
  const literalRoot = { ...spec, root: 'coana/custom' }
  expect(parseCacheSpec(literalRoot)).toEqual(literalRoot)
  expect(() => parseCacheSpec({ ...spec, unexpected: true })).toThrow(
    'protocol',
  )
  expect(() => buildCacheCli('', { ...pin, cache: spec })).toThrow('marker')
})

it('requires one real cache pin marker in the helper', () => {
  const pinWithCache = { ...pin, cache: spec }
  expect(() =>
    buildCacheCli('// const cachePin = null\n', pinWithCache),
  ).toThrow('one Coana cache pin marker')
  expect(() =>
    buildCacheCli(source + '\nconst cachePin = null\n', pinWithCache),
  ).toThrow('one Coana cache pin marker')
})

it('writes the standalone cache CLI to the distribution directory', async () => {
  const { root } = fixture()
  const metadata = { ...pin, cache: spec }
  await copyCoanaCache(path.join(repo, 'src'), root, metadata)
  expect(readFileSync(path.join(root, 'coana-cache.mjs'), 'utf8')).toBe(
    buildCacheCli(source, metadata),
  )
})

// Socket CLI cache helper. Keep the on-disk format compatible with Coana.

import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function populateDirAtomically(targetDir, populate) {
  if (existsSync(targetDir)) {
    return
  }
  const parentDir = dirname(targetDir)
  await mkdir(parentDir, { recursive: true })
  const tmpDir = await mkdtemp(join(parentDir, `.${basename(targetDir)}-`))
  try {
    await populate(tmpDir)
    await chmod(tmpDir, 0o755)
    await rename(tmpDir, targetDir).catch(e => {
      if (!existsSync(targetDir)) {
        throw e
      }
    })
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}
export async function writeFileAtomically(path, data) {
  const tmpPath = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, data)
    await rename(tmpPath, path)
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

const SHA256 = /^[0-9a-f]{64}$/
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/
const COMPONENT = /^[A-Za-z][0-9A-Za-z-]*$/
const TEMP_DIR = /^\.[0-9a-f]{64}-/
// The distribution build replaces this declaration for releases with cache rules.
const cachePin = null
export function cacheRules(version, pin = cachePin) {
  return pin?.version === version ? pin : undefined
}

export function cacheLocation(rules, platform = process.platform) {
  return (
    rules?.locations[platform] ??
    rules?.locations.default ?? {
      env: ['XDG_CACHE_HOME'],
      homePath: '.cache',
    }
  )
}

export function cacheRoot(rules) {
  const location = cacheLocation(rules)
  const root = rules?.root ?? 'socket/coana/v1'
  for (const name of location.env) {
    const base = process.env[name]
    if (base && isAbsolute(base)) {
      return join(base, root)
    }
  }
  return join(homedir(), location.homePath, root)
}
const OUT_OF_SPACE_CODES = new Set(['ENOSPC', 'EDQUOT'])
const NOT_WRITABLE_CODES = new Set([
  'EACCES',
  'EPERM',
  'EROFS',
  ...OUT_OF_SPACE_CODES,
])
export function within(dir, path) {
  const fromDir = relative(dir, path)
  return !fromDir.startsWith('..') && !isAbsolute(fromDir)
}

export class CacheNotWritable extends Error {
  constructor(outOfSpace, cause, rules) {
    const location = cacheLocation(rules)
    const remedy = location.env.length
      ? ` Set ${location.env[0]} to a writable directory.`
      : ''
    super(
      outOfSpace
        ? `The disk holding the Coana cache in ${cacheRoot(rules)} is out of space (${cause.message}). Free some space.${remedy}`
        : `Could not write to the Coana cache in ${cacheRoot(rules)} (${cause.message}).${remedy}`,
      { cause },
    )
  }
  /** `e` as a {@link CacheNotWritable} when it is such a failure of a path in the cache. */
  static from(e, rules) {
    if (e instanceof CacheNotWritable) {
      return e
    }
    if (!(e instanceof Error)) {
      return undefined
    }
    const { code = '', dest, path: source } = e
    if (!NOT_WRITABLE_CODES.has(code)) {
      return undefined
    }
    const outOfSpace = OUT_OF_SPACE_CODES.has(code)
    const paths = (
      outOfSpace && dest !== undefined ? [dest] : [source, dest]
    ).filter(p => p !== undefined)
    const ofCache =
      paths.length === 0
        ? outOfSpace
        : paths.some(
            path =>
              within(cacheRoot(rules), path) || within(path, cacheRoot(rules)),
          )
    return ofCache ? new CacheNotWritable(outOfSpace, e, rules) : undefined
  }
}
export class InvalidCacheKey extends Error {}
export async function writing(f, rules) {
  try {
    return await f()
  } catch (e) {
    throw CacheNotWritable.from(e, rules) ?? e
  }
}
export function objectDir(sha256, rules) {
  if (!SHA256.test(sha256)) {
    throw new InvalidCacheKey(`Invalid SHA-256: ${sha256}`)
  }
  return join(cacheRoot(rules), rules?.objects ?? 'objects', sha256)
}
export function versionSegment(version) {
  if (!VERSION.test(version)) {
    throw new InvalidCacheKey(`Invalid Coana version: ${version}`)
  }
  return version
}
export function indexFile(version, component) {
  const rules = cacheRules(version)
  if (!COMPONENT.test(component)) {
    throw new InvalidCacheKey(`Invalid component name: ${component}`)
  }
  const template = rules?.lookup ?? 'versions/%VERSION%/%COMPONENT%'
  return join(
    cacheRoot(rules),
    template
      .replace('%VERSION%', versionSegment(version))
      .replace('%COMPONENT%', component),
  )
}
export async function lookup(version, component) {
  const index = indexFile(version, component)
  const sha256 = (await readFile(index, 'utf8').catch(() => '')).trim()
  if (!SHA256.test(sha256)) {
    return undefined
  }
  const rules = cacheRules(version)
  const dir = objectDir(sha256, rules)
  const isDirectory = await stat(dir).then(
    s => s.isDirectory(),
    () => false,
  )
  if (!isDirectory) {
    return undefined
  }
  const now = new Date()
  await utimes(index, now, now)
    .catch(() => writeFileAtomically(index, sha256))
    .catch(() => {})
  return dir
}
export async function install(version, component, sha256, populate) {
  const rules = cacheRules(version)
  const target = objectDir(sha256, rules)
  const index = indexFile(version, component)
  await writing(() => mkdir(dirname(index), { recursive: true }), rules)
  await writing(
    () =>
      populateDirAtomically(target, dir => {
        void sweepAbandonedTempDirs(rules)
        return populate(dir)
      }),
    rules,
  )
  await writing(() => writeFileAtomically(index, sha256), rules)
  return target
}
const sweeps = new Map()
export function sweepAbandonedTempDirs(rules) {
  const objects = join(cacheRoot(rules), rules?.objects ?? 'objects')
  let sweep = sweeps.get(objects)
  if (sweep === undefined) {
    sweep = removeAbandoned(objects)
    sweeps.set(objects, sweep)
  }
  return sweep
}

export async function removeAbandoned(objects, maxAge = 86400000) {
  const names = await readdir(objects).catch(() => [])
  await Promise.all(
    names
      .filter(name => TEMP_DIR.test(name))
      .map(async name => {
        const dir = join(objects, name)
        const age = await ageMs(dir)
        if (age !== undefined && age > maxAge) {
          await rm(dir, { recursive: true, force: true }).catch(() => {})
        }
      }),
  )
}
export async function ageMs(path) {
  return stat(path).then(
    s => Date.now() - s.ctimeMs,
    () => undefined,
  )
}

const USAGE = `usage: coana-cache.mjs lookup <version> <component>
       coana-cache.mjs install <version> <component> <sha256> <extracted-dir>`
const NOT_CACHED = 4
export async function moveEntry(from, to) {
  try {
    await rename(from, to)
  } catch (error) {
    if (error.code !== 'EXDEV') {
      throw error
    }
    await cp(from, to, { recursive: true, verbatimSymlinks: true })
  }
}

export async function moveInto(extractedDir, dir) {
  for (const name of await readdir(extractedDir)) {
    // Keep cross-device copies serial to bound filesystem I/O.
    // eslint-disable-next-line no-await-in-loop
    await moveEntry(join(extractedDir, name), join(dir, name))
  }
}

export async function main(
  args,
  stdout = process.stdout,
  stderr = process.stderr,
) {
  const [command, ...rest] = args
  if (command === 'lookup' && rest.length === 2) {
    const [version, component] = rest
    const dir = await lookup(version, component)
    if (dir === undefined) {
      return NOT_CACHED
    }
    stdout.write(`${dir}\n`)
    return 0
  }
  if (command === 'install' && rest.length === 4) {
    const [version, component, sha256, extracted] = rest
    const dir = await install(version, component, sha256, tmp =>
      moveInto(extracted, tmp),
    )
    await rm(extracted, { recursive: true, force: true }).catch(() => {})
    stdout.write(`${dir}\n`)
    return 0
  }
  stderr.write(`${USAGE}\n`)
  return 2
}
// The helper runs as a standalone file in Node and as a worker in SEA.
export function isCacheEntry(entry = process.argv[1]) {
  if (!entry) {
    return false
  }
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url
  } catch {
    return false
  }
}
if (import.meta.main ?? isCacheEntry()) {
  process.exitCode = await main(process.argv.slice(2)).catch(e => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`)
    if (e instanceof InvalidCacheKey) {
      return 2
    }
    return e instanceof CacheNotWritable ? 3 : 1
  })
}

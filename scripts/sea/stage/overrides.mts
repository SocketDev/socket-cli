import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

import semver from 'semver'
import { createSync } from 'tar'

import {
  SEA_OVERRIDES,
  SEA_OVERRIDE_INDEX,
} from '../../../src/sea/paths/overrides.mts'

import type { EmbeddedOverride } from '../../../src/sea/paths/overrides.mts'

// Only pack tracked files. A local build must never ship an untracked .env,
// editor backup, or node_modules tree. Use the Git mode even on Windows.
export function stageOverrides(stage: string, root: string) {
  const cwd = path.resolve(root, 'src/commands/optimize/packages/npm')
  const checkedDirectories = new Set([path.resolve(root)])
  const checkDirectory = (directory: string) => {
    let dir = directory
    while (!checkedDirectories.has(dir)) {
      if (!lstatSync(dir).isDirectory()) {
        throw new Error(`Expected a directory: ${dir}`)
      }
      checkedDirectories.add(dir)
      dir = path.dirname(dir)
    }
  }
  checkDirectory(cwd)
  const out = path.join(stage, SEA_OVERRIDES)
  mkdirSync(out, { recursive: true })
  const files = execFileSync('git', ['ls-files', '--stage', '-z', '--', '.'], {
    cwd,
    encoding: 'utf8',
  })
  const packages = new Map<string, Map<string, number>>()
  for (const row of files.split('\0')) {
    if (!row) {
      continue
    }
    const match = /^(100644|100755) [a-f0-9]+ 0\t([a-z0-9._-]+)\/(.+)$/u.exec(
      row,
    )
    if (!match || match[3]!.startsWith('@')) {
      throw new Error(`Invalid override file: ${row}`)
    }
    const folder = match[2]!
    const entries = packages.get(folder) ?? new Map<string, number>()
    entries.set(match[3]!, match[1] === '100755' ? 0o755 : 0o644)
    packages.set(folder, entries)
  }
  if (!packages.size) {
    throw new Error('No tracked npm overrides found.')
  }
  const index: EmbeddedOverride[] = []
  for (const [folder, files] of packages) {
    const dir = path.join(cwd, folder)
    for (const file of files.keys()) {
      const filename = path.join(dir, file)
      checkDirectory(path.dirname(filename))
      if (!lstatSync(filename).isFile()) {
        throw new Error(`Expected a regular file: ${filename}`)
      }
    }
    if (!files.has('package.json') || !files.has('LICENSE')) {
      throw new Error(`Expected package.json and LICENSE: ${folder}`)
    }
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    if (
      pkg.name !== `@socketregistry/${folder}` ||
      !/^\d+\.\d+\.\d+$/u.test(pkg.version) ||
      !pkg.license ||
      pkg.scripts ||
      pkg.dependencies ||
      pkg.optionalDependencies ||
      pkg.peerDependencies
    ) {
      throw new Error(
        `Expected a self-contained npm override with a license: ${folder}`,
      )
    }
    const upstreamCompatRange: unknown = pkg.socket?.upstreamCompatRange
    if (
      upstreamCompatRange !== undefined &&
      (typeof upstreamCompatRange !== 'string' ||
        !semver.validRange(upstreamCompatRange))
    ) {
      throw new Error(`Invalid upstreamCompatRange: ${folder}`)
    }
    const tar = createSync(
      {
        cwd: dir,
        prefix: 'package',
        portable: true,
        noMtime: true,
        strict: true,
        noDirRecurse: true,
        onWriteEntry(entry) {
          if (entry.type !== 'File') {
            throw new Error(`Expected a regular file: ${entry.path}`)
          }
          entry.mode = files.get(entry.path)!
        },
      },
      [...files.keys()],
    )
    const bytes = gzipSync(Buffer.concat([...tar]), { level: 9 })
    // RFC 1952 reserves 255 for an unknown OS. Normalize the header so the
    // same bytes get the same archive name across operating systems.
    bytes[9] = 255
    const hash = createHash('sha512').update(bytes).digest()
    const file = `${folder}-${pkg.version}-${hash.toString('hex', 0, 10)}.tgz`
    writeFileSync(path.join(out, file), bytes)
    index.push({
      name: folder.replace(/^(.+)__(.+)$/u, '@$1/$2'),
      version: pkg.version,
      file,
      integrity: `sha512-${hash.toString('base64')}`,
      // Yarn Classic requires the SHA-1 fragment as well as the SHA-512 SRI.
      sha1: createHash('sha1').update(bytes).digest('hex'),
      license: pkg.license,
      ...(pkg.bin ? { bin: pkg.bin } : {}),
      ...(upstreamCompatRange !== undefined ? { upstreamCompatRange } : {}),
    })
  }
  const data = JSON.stringify(index)
  writeFileSync(path.join(out, SEA_OVERRIDE_INDEX), data)
  const file = `${SEA_OVERRIDES}/${SEA_OVERRIDE_INDEX}`
  return {
    id: 'npm-overrides',
    file,
    stagedFiles: new Set([
      file,
      ...index.map(pkg => `${SEA_OVERRIDES}/${pkg.file}`),
    ]),
    count: index.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  }
}

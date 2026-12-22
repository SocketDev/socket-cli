/**
 * @file Tests for @socketregistry/hyrious__bun.lockb npm package override.
 */
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { extract } from 'tar'
import { describe, expect, it } from 'vitest'

import { getNpmBinPath } from '../../../../../../../src/utils/npm-paths.mts'
import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const execFileAsync = promisify(execFile)
const UTF8 = 'utf8'
const testNpmFixturePath = path.resolve(
  import.meta.dirname,
  '../../../../../../fixtures/registry',
)
const { eco, pkgPath, skip, sockRegPkgName } = setupNpmPackageTest(
  import.meta.url,
)

const LOCKB_HEADER = new TextEncoder().encode(
  '#!/usr/bin/env bun\nbun-lockfile-format-v0\n',
)

// Bytes one package occupies across the struct-of-arrays package list:
// name(8) + name_hash(8) + resolution(64) + dependencies(8) + resolutions(8)
// + meta(88) + bin(20) + scripts(48).
const PACKAGE_STRIDE = 8 + 8 + 64 + 8 + 8 + 88 + 20 + 48

interface CraftLockfileOptions {
  depsLength?: number | undefined
  depsOff?: number | undefined
  invertFirstBuffer?: boolean | undefined
  listLen: number
  overrunFirstBuffer?: boolean | undefined
  packageBytes?: number | undefined
}

// Builds a lockfile whose header passes every structural check but whose
// declared counts and offsets can exceed the bytes actually present.
function craftLockfile(options: CraftLockfileOptions): Uint8Array {
  const {
    depsLength,
    depsOff,
    invertFirstBuffer,
    listLen,
    overrunFirstBuffer,
    packageBytes,
  } = options
  const beginAt = LOCKB_HEADER.byteLength + 4 + 32 + 8 * 6
  const endAt = beginAt + (packageBytes ?? 0)
  const total = endAt + 96
  const buf = new ArrayBuffer(total)
  const bytes = new Uint8Array(buf)
  const view = new DataView(buf)
  bytes.set(LOCKB_HEADER, 0)
  let pos = LOCKB_HEADER.byteLength
  view.setUint32(pos, 2, true)
  // Step past the format field and the 32-byte meta_hash, both left as zeros.
  pos += 4 + 32
  const writeU64 = (n: number) => {
    view.setUint32(pos, n >>> 0, true)
    view.setUint32(pos + 4, Math.floor(n / 2 ** 32), true)
    pos += 8
  }
  writeU64(total)
  writeU64(listLen)
  // input_alignment and field_count are both fixed at 8.
  writeU64(8)
  writeU64(8)
  writeU64(beginAt)
  writeU64(endAt)
  // Six (start, end) descriptor pairs, each naming an empty buffer.
  for (let i = 0, at = endAt; i < 6; i += 1, at += 16) {
    view.setUint32(at, at + 16, true)
    view.setUint32(at + 8, at + 16, true)
  }
  if (invertFirstBuffer) {
    view.setUint32(endAt, endAt + 32, true)
    view.setUint32(endAt + 8, endAt + 16, true)
  }
  if (overrunFirstBuffer) {
    view.setUint32(endAt + 8, total + 4096, true)
  }
  if (depsLength !== undefined) {
    // packages[1].dependencies sits at the second slot of the dependencies
    // field, which follows name, name_hash, and resolution.
    const at = beginAt + (8 + 8 + 64) * listLen + 8
    view.setUint32(at, depsOff ?? 0, true)
    view.setUint32(at + 4, depsLength, true)
  }
  return bytes
}

function resolution(
  tag: number,
  fields: ReadonlyArray<readonly [number, string]>,
) {
  const bytes = new Uint8Array(64)
  bytes[0] = tag
  for (let i = 0, { length } = fields; i < length; i += 1) {
    const field = fields[i]!
    bytes.set(new TextEncoder().encode(field[1]), field[0])
  }
  return bytes
}

// @hyrious/bun.lockb has no unit tests.
// https://github.com/hyrious/bun.lockb/tree/v0.0.4
// Test case from https://github.com/daggerok/bun-examples/tree/master/hello-bun.
describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  const hyriousBunLockbIndex = skip
    ? undefined
    : require(path.join(pkgPath, 'index.cjs'))

  it('runs the packed lockb CLI without the repo dependencies', async () => {
    const cwd = mkdtempSync(path.join(os.tmpdir(), 'lockb-'))
    try {
      // Packing can be slow on a Windows runner while other tests use the disk.
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          getNpmBinPath(),
          'pack',
          '--offline',
          '--ignore-scripts',
          '--silent',
          pkgPath,
        ],
        { cwd, encoding: UTF8, timeout: 30_000 },
      )
      await extract({ cwd, file: path.join(cwd, stdout.trim()), strip: 1 })
      const pkg = JSON.parse(readFileSync(path.join(cwd, 'package.json'), UTF8))
      const run = async (arg: string) => {
        const result = await execFileAsync(
          process.execPath,
          ['--no-global-search-paths', pkg.bin.lockb, arg],
          { cwd, encoding: UTF8, timeout: 8_000 },
        )
        return result.stdout
      }
      expect(await run('--help')).toContain('lockb [bun.lockb]')
      expect(await run('-v')).toBe(`${pkg.name}, ${pkg.version}\n`)
      expect(await run(path.join(testNpmFixturePath, 'bun.lockb'))).toBe(
        readFileSync(path.join(testNpmFixturePath, 'yarn.lock'), UTF8),
      )
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  }, 60_000)

  it('rejects a damaged header before decoding the package table', () => {
    const bytes = craftLockfile({ listLen: 0 })
    bytes[0] = 0
    expect(() => hyriousBunLockbIndex.parse(bytes)).toThrow('invalid lockfile')
  })

  it('parses bun.lockb into yarn.lock contents', () => {
    const lockbPath = path.join(testNpmFixturePath, 'bun.lockb')
    const yarnLockPath = path.join(testNpmFixturePath, 'yarn.lock')
    const lockb = readFileSync(lockbPath)
    const yarnLock = readFileSync(yarnLockPath, UTF8)
    expect(hyriousBunLockbIndex.parse(lockb)).toBe(yarnLock)
  })

  it('formats npm integrity algorithms and dependency groups from a complete buffer', () => {
    const packageCount = 6
    const dependencies = [
      { name: 'normal', behavior: 2, request: '^2', target: 2 },
      { name: 'optional', behavior: 4, request: '^3', target: 3 },
      { name: 'dev-tool', behavior: 8, request: '~4', target: 4 },
      { name: 'peer', behavior: 16, request: '^4', target: 0 },
      { name: 'normal', behavior: 2, request: '~2', target: 2 },
      { name: 'local', behavior: 2, request: '^5', target: 5 },
    ]
    const headerSize = LOCKB_HEADER.length + 4 + 32 + 8 * 6
    const descriptors = headerSize + PACKAGE_STRIDE * packageCount
    const resolutionStart = descriptors + 48
    const resolutionSize = dependencies.length * 4
    const dependencyStart = resolutionStart + resolutionSize + 16
    const dependencyEnd = dependencyStart + dependencies.length * 26
    const lock = new Uint8Array(dependencyEnd + 32)
    lock.set(
      craftLockfile({
        listLen: packageCount,
        packageBytes: PACKAGE_STRIDE * packageCount,
      }).subarray(0, descriptors),
    )
    const view = new DataView(lock.buffer)
    view.setUint32(LOCKB_HEADER.length + 4 + 32, lock.length, true)
    const writeDescriptor = (at: number, from: number, to = from) => {
      view.setUint32(at, from, true)
      view.setUint32(at + 8, to, true)
    }
    writeDescriptor(descriptors, descriptors + 16)
    writeDescriptor(descriptors + 16, descriptors + 32)
    writeDescriptor(
      resolutionStart - 16,
      resolutionStart,
      resolutionStart + resolutionSize,
    )
    writeDescriptor(dependencyStart - 16, dependencyStart, dependencyEnd)
    writeDescriptor(dependencyEnd, dependencyEnd + 16)
    writeDescriptor(dependencyEnd + 16, dependencyEnd + 32)
    const names = ['main', 'normal', 'optional', 'dev-tool', 'local']
    for (const [index, name] of names.entries()) {
      const slot = index + 1
      lock.set(new TextEncoder().encode(name), headerSize + slot * 8)
      const resolution = headerSize + 16 * packageCount + slot * 64
      lock[resolution] = 2
      view.setUint32(resolution + 16, slot, true)
      const metadata = headerSize + 96 * packageCount + slot * 88
      lock[metadata + 20] = slot
      lock[metadata + 21] = slot
    }
    const mainDependencies = headerSize + 80 * packageCount + 8
    view.setUint32(mainDependencies + 4, dependencies.length, true)
    for (const [
      index,
      { behavior, name, request, target },
    ] of dependencies.entries()) {
      view.setUint32(resolutionStart + index * 4, target, true)
      const edge = dependencyStart + index * 26
      lock.set(new TextEncoder().encode(name), edge)
      lock[edge + 16] = behavior
      lock.set(new TextEncoder().encode(request), edge + 18)
    }
    const text: string = hyriousBunLockbIndex.parse(lock)
    for (const algorithm of ['sha1', 'sha256', 'sha384', 'sha512']) {
      expect(text).toContain(`integrity ${algorithm}-`)
    }
    expect(text).toContain('  dependencies:\n    normal "^2"')
    expect(text).toContain('  optionalDependencies:\n    optional "^3"')
    expect(text).toContain('  devDependencies:\n    dev-tool "~4"')
    expect(text).not.toContain('    peer "^4"')
    expect(text).toContain('normal@^2, normal@~2:')
    expect(text).toContain('\nlocal@^5:\n  version "5.0.0"\n  resolved ""\n\n')
  })

  describe('resolution encodings', () => {
    const resolutionModule = skip
      ? undefined
      : require(path.join(pkgPath, 'resolution.cjs'))
    const binaryModule = skip
      ? undefined
      : require(path.join(pkgPath, 'binary.cjs'))
    const buffers = { string_bytes: new Uint8Array() }

    it.each([
      { tag: 4, expected: 'folder' },
      { tag: 8, expected: 'folder' },
      { tag: 80, expected: 'folder' },
      { tag: 72, expected: 'workspace:folder' },
      { tag: 64, expected: 'link:folder' },
      { tag: 100, expected: 'module:folder' },
    ])('formats path resolution tag $tag', ({ tag, expected }) => {
      const bytes = resolution(tag, [[8, 'folder']])
      expect(resolutionModule.fmt_resolution(bytes, buffers)).toBe(expected)
      expect(resolutionModule.fmt_url(bytes, buffers)).toBe(expected)
    })

    it.each([
      { tag: 32, prefix: 'git+' },
      { tag: 16, prefix: 'github:' },
      { tag: 24, prefix: 'gitlab:' },
    ])(
      'prefers the resolved revision for repository tag $tag',
      ({ tag, prefix }) => {
        const bytes = resolution(tag, [
          [8, 'owner'],
          [16, 'repo'],
          [24, 'main'],
          [32, 'tag-abc'],
        ])
        expect(resolutionModule.fmt_resolution(bytes, buffers)).toBe(
          `${prefix}owner/repo#abc`,
        )
        bytes.fill(0, 32, 40)
        expect(resolutionModule.fmt_resolution(bytes, buffers)).toBe(
          `${prefix}owner/repo#main`,
        )
      },
    )

    it.each([
      ['repo', 'git+repo'],
      ['host:x', 'git+ssh://host:x'],
      ['u@host:x', 'git+ssh://u@host:x'],
      ['u@host/x', 'git+ssh://u@host/x'],
      ['host://', 'git+host://'],
      ['r', 'git+r'],
    ])('formats an ownerless Git reference %s', (repo, expected) => {
      const bytes = resolution(32, [[16, repo]])
      expect(resolutionModule.fmt_resolution(bytes, buffers)).toBe(expected)
    })

    it('rejects short resolution records and ignores unknown resolution tags', () => {
      const short = new Uint8Array(63)
      expect(() => resolutionModule.fmt_resolution(short, buffers)).toThrow(
        'resolution too short',
      )
      expect(() => resolutionModule.fmt_url(short, buffers)).toThrow(
        'resolution too short',
      )
      expect(resolutionModule.fmt_url(resolution(255, []), buffers)).toBe('')
    })

    it('retains npm prerelease and build fields independently from its URL', () => {
      const bytes = resolution(2, [
        [8, 'tarball'],
        [32, 'alpha'],
        [48, 'build'],
      ])
      const view = new DataView(bytes.buffer)
      view.setUint32(16, 1, true)
      view.setUint32(20, 2, true)
      view.setUint32(24, 3, true)
      expect(resolutionModule.fmt_resolution(bytes, buffers)).toBe(
        '1.2.3-alpha+build',
      )
      expect(resolutionModule.fmt_url(bytes, buffers)).toBe('tarball')
    })

    it('decodes unaligned external string offsets', () => {
      const bytes = new Uint8Array(9)
      const view = new DataView(bytes.buffer, 1)
      view.setUint32(0, 2, true)
      view.setUint32(4, 0x80_00_00_04, true)
      expect(
        binaryModule.str(bytes.subarray(1), {
          string_bytes: new TextEncoder().encode('xxnametail'),
        }),
      ).toBe('name')
    })
  })

  describe('rejects hostile input without allocating', () => {
    it('rejects a package count the file cannot back', () => {
      expect(() =>
        hyriousBunLockbIndex.parse(craftLockfile({ listLen: 0x20_00_00_00 })),
      ).toThrow(/package list exceeds file size/)
    })

    it('rejects the maximum package count', () => {
      expect(() =>
        hyriousBunLockbIndex.parse(craftLockfile({ listLen: 0xff_ff_ff_ff })),
      ).toThrow(TypeError)
    })

    it('rejects an entry count larger than its buffer', () => {
      expect(() =>
        hyriousBunLockbIndex.parse(
          craftLockfile({
            depsLength: 0xff_ff_ff_ff,
            listLen: 2,
            packageBytes: PACKAGE_STRIDE * 2,
          }),
        ),
      ).toThrow(/entry list exceeds buffer/)
    })

    it('rejects an entry offset past its buffer', () => {
      expect(() =>
        hyriousBunLockbIndex.parse(
          craftLockfile({
            depsLength: 1,
            depsOff: 0xff_ff_ff_ff,
            listLen: 2,
            packageBytes: PACKAGE_STRIDE * 2,
          }),
        ),
      ).toThrow(/entry list exceeds buffer/)
    })

    it('rejects an inverted buffer range', () => {
      expect(() =>
        hyriousBunLockbIndex.parse(
          craftLockfile({
            invertFirstBuffer: true,
            listLen: 1,
            packageBytes: PACKAGE_STRIDE,
          }),
        ),
      ).toThrow(/invalid buffer range/)
    })

    it('rejects a buffer range past the end of the file', () => {
      expect(() =>
        hyriousBunLockbIndex.parse(
          craftLockfile({
            listLen: 1,
            overrunFirstBuffer: true,
            packageBytes: PACKAGE_STRIDE,
          }),
        ),
      ).toThrow(/invalid buffer range/)
    })

    it('rejects a truncated end offset after reading the complete fixed header', () => {
      const full = craftLockfile({ listLen: 0 })
      const headerSize = LOCKB_HEADER.length + 4 + 32
      expect(() =>
        hyriousBunLockbIndex.parse(full.subarray(0, headerSize + 4)),
      ).toThrow('too short')
    })

    it('rejects truncated buffers at every stage', () => {
      const full = craftLockfile({
        listLen: 2,
        packageBytes: PACKAGE_STRIDE * 2,
      })
      for (const at of [0, 20, 42, 60, 100, 126, 300, full.byteLength - 1]) {
        expect(() => hyriousBunLockbIndex.parse(full.subarray(0, at))).toThrow(
          TypeError,
        )
      }
    })

    it('rejects promptly rather than allocating', () => {
      const started = Date.now()
      expect(() =>
        hyriousBunLockbIndex.parse(craftLockfile({ listLen: 0xff_ff_ff_ff })),
      ).toThrow(TypeError)
      expect(() =>
        hyriousBunLockbIndex.parse(
          craftLockfile({
            depsLength: 0xff_ff_ff_ff,
            listLen: 2,
            packageBytes: PACKAGE_STRIDE * 2,
          }),
        ),
      ).toThrow(TypeError)
      expect(Date.now() - started).toBeLessThan(500)
    })
  })
})

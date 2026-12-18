/**
 * @file Deep-entry smoke test for every npm override: each shipped .js file
 *   must be reachable through the package's exports map by BOTH its
 *   extension-ful specifier and its extensionless form, the way it is against
 *   upstream packages that ship no exports map at all. Resolution runs
 *   through Node itself: every override is symlinked into a scratch
 *   node_modules and probed with require.resolve, so the verdict is the real
 *   resolver's, not a reimplementation's.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  promises as fs,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { NPM_PACKAGES_PATH } from '../../../../../../utils/npm-package.mts'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'exports-surface-'))
mkdirSync(path.join(scratch, 'node_modules'), { recursive: true })
const scratchRequire = createRequire(path.join(scratch, 'probe.js'))

afterAll(async () => {
  await fs.rm(scratch, { recursive: true, force: true })
})

function upstreamNameOf(dirName: string): string {
  const match = /^(.+?)__(.+)$/.exec(dirName)
  return match ? `@${match[1]}/${match[2]}` : dirName
}

function linkIntoScratch(pkgDir: string, upstreamName: string): void {
  const linkPath = path.join(scratch, 'node_modules', upstreamName)
  if (existsSync(linkPath)) {
    return
  }
  mkdirSync(path.dirname(linkPath), { recursive: true })
  symlinkSync(pkgDir, linkPath, 'junction')
}

function shippedJsFiles(pkgDir: string, rel = ''): string[] {
  const out: string[] = []
  const entries = readdirSync(path.join(pkgDir, rel))
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const entry = entries[i]!
    if (entry === 'node_modules' || entry.startsWith('.')) {
      continue
    }
    const relPath = rel ? `${rel}/${entry}` : entry
    const stat = statSync(path.join(pkgDir, relPath))
    if (stat.isDirectory()) {
      out.push(...shippedJsFiles(pkgDir, relPath))
    } else if (entry.endsWith('.js')) {
      out.push(relPath)
    }
  }
  return out
}

describe('npm > exports surface', () => {
  // Pick up new packages before they are staged. Skip ignored build output.
  const pkgNames = execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '--deduplicate',
      '-z',
      '--',
      ':(glob)*/package.json',
    ],
    { cwd: NPM_PACKAGES_PATH, encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean)
    .map(file => path.dirname(file))

  it('type-checks calls through the public package names', () => {
    for (const name of [
      'array.prototype.map',
      'array-includes',
      'asynciterator.prototype',
      'iterator.prototype',
      'object.groupby',
    ]) {
      linkIntoScratch(path.join(NPM_PACKAGES_PATH, name), name)
    }
    writeFileSync(
      path.join(scratch, 'consumer.cts'),
      `
      import map = require('array.prototype.map')
      import includes = require('array-includes')
      import iteratorPrototype = require('iterator.prototype')
      import asyncIteratorPrototype = require('asynciterator.prototype')
      import groupBy = require('object.groupby')
      import getGroupBy = require('object.groupby/polyfill')
      import shimMap = require('array.prototype.map/shim')
      import getIncludes = require('array-includes/polyfill')
      const doubled: number[] = map([1, 2], (x: number) => x * 2)
      const strings: string[] = map(doubled, x => x.toFixed())
      const found: boolean = includes(strings, '2', 0)
      const groups: Partial<Record<string, number[]>> =
        getGroupBy()(doubled, x => x.toFixed())
      const mapper: typeof Array.prototype.map = shimMap()
      const search: typeof Array.prototype.includes = getIncludes()
      const grouped = groupBy.implementation(strings, x => x.length)
      const iter: typeof iteratorPrototype = iteratorPrototype[Symbol.iterator]()
      const asyncIter: typeof asyncIteratorPrototype = asyncIteratorPrototype[Symbol.asyncIterator]()
      const syncIter: typeof asyncIteratorPrototype = asyncIteratorPrototype[Symbol.iterator]()
      // @ts-expect-error the prototype does not define next()
      iteratorPrototype.next()
      // @ts-expect-error the callback returns numbers
      const wrong: string[] = map(doubled, x => x + 1)
      // @ts-expect-error map needs a callback
      map(doubled)
      // @ts-expect-error includes needs a search value
      includes(strings)
    `,
    )
    const compiler = path.resolve(
      path.dirname(require.resolve('@typescript/native-preview/package.json')),
      'bin/tsgo.js',
    )
    const result = spawnSync(
      process.execPath,
      [
        compiler,
        '--noEmit',
        '--strict',
        '--target',
        'esnext',
        '--module',
        'nodenext',
        'consumer.cts',
      ],
      { cwd: scratch, encoding: 'utf8' },
    )
    expect(
      result.status,
      result.error?.message ?? result.stdout + result.stderr,
    ).toBe(0)
  })

  for (let i = 0, { length } = pkgNames; i < length; i += 1) {
    const pkgName = pkgNames[i]!
    const pkgDir = path.join(NPM_PACKAGES_PATH, pkgName)
    const upstreamName = upstreamNameOf(pkgName)

    it(`${pkgName}: every shipped .js resolves with and without extension`, () => {
      expect(existsSync(path.join(pkgDir, 'package.json'))).toBe(true)
      linkIntoScratch(pkgDir, upstreamName)
      expect(() => scratchRequire.resolve(upstreamName)).not.toThrow()
      for (const file of shippedJsFiles(pkgDir)) {
        expect(
          () => scratchRequire.resolve(`${upstreamName}/${file}`),
          `${upstreamName}/${file} does not resolve`,
        ).not.toThrow()
        expect(
          () => scratchRequire.resolve(`${upstreamName}/${file.slice(0, -3)}`),
          `${upstreamName}/${file.slice(0, -3)} does not resolve`,
        ).not.toThrow()
      }
    })
  }
})

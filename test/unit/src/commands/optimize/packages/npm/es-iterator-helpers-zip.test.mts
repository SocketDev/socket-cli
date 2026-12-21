import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createNpmFallbackLoader } from '../../../../../../utils/npm-fallback.mts'
import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const { eco, pkgPath, skip, sockRegPkgName } = setupNpmPackageTest(
  import.meta.url,
  { package: 'es-iterator-helpers' },
)
const fallbackLoad = createNpmFallbackLoader({ disabledPaths: ['Iterator'] })

describe.each(['entry', 'fallback'])(
  `${eco} > ${sockRegPkgName} > joint > %s`,
  { skip },
  mode => {
    function loadSub(subPath: string) {
      if (skip) {
        return undefined
      }
      return mode === 'entry'
        ? require(path.join(pkgPath, subPath))
        : fallbackLoad(
            require.resolve(path.join(pkgPath, subPath, 'implementation.js')),
          )
    }
    describe('joint iteration', () => {
      it('concatenates empty and nonempty iterables in order', () => {
        expect(
          Array.from(loadSub('Iterator.concat')([], [1, 2], [], [3])),
        ).toEqual([1, 2, 3])
      })
      it('closes a concatenated iterator when its active source has no return method', () => {
        const events: string[] = []
        const source = {
          [Symbol.iterator]() {
            events.push('opened')
            return [1, 2].values()
          },
        }
        const untouched = {
          [Symbol.iterator]() {
            events.push('opened later')
            return [3].values()
          },
        }
        const iter = loadSub('Iterator.concat')(source, untouched)
        expect(iter.next()).toEqual({ done: false, value: 1 })
        expect(iter.return()).toEqual({ done: true, value: undefined })
        expect(iter.next()).toEqual({ done: true, value: undefined })
        expect(events).toEqual(['opened'])
      })

      it('rejects non-iterable sources and padding and non-object zip options', () => {
        const zip = loadSub('Iterator.zip')
        const zipKeyed = loadSub('Iterator.zipKeyed')
        expect(() => zip({}, {})).toThrow()
        expect(() => zip([], 1)).toThrow()
        expect(() => zipKeyed({}, 1)).toThrow()
        expect(() => zip([[1]], { mode: 'longest', padding: {} })).toThrow()
      })

      it('rejects a primitive return value while closing the other sources', () => {
        const closed: string[] = []
        const first = {
          [Symbol.iterator]() {
            return this
          },
          next() {
            return { value: 1, done: false }
          },
          return() {
            closed.push('first')
            return { value: undefined, done: true }
          },
        }
        const second = {
          [Symbol.iterator]() {
            return this
          },
          next() {
            return { value: 2, done: false }
          },
          return() {
            closed.push('second')
            return false
          },
        }
        const zipped = loadSub('Iterator.zip')([first, second])
        expect(zipped.next()).toEqual({ value: [1, 2], done: false })
        expect(() => zipped.return()).toThrow()
        expect(zipped.next().done).toBe(true)
        expect(closed).toEqual(['second', 'first'])
      })

      it('zips to the shortest source by default', () => {
        expect(
          Array.from(loadSub('Iterator.zip')([[1, 2], ['first']])),
        ).toEqual([[1, 'first']])
      })
      it('pads the longest zip and rejects unequal strict sources', () => {
        const zip = loadSub('Iterator.zip')
        expect(
          Array.from(
            zip([[1, 2], ['first']], {
              mode: 'longest',
              padding: [0, 'missing'],
            }),
          ),
        ).toEqual([
          [1, 'first'],
          [2, 'missing'],
        ])
        expect(() =>
          Array.from(zip([[1, 2], ['first']], { mode: 'strict' })),
        ).toThrow()
      })
      it.each(['shortest', 'strict', 'longest'])(
        'keeps %s zip completed after exhaustion',
        zipMode => {
          const zipped = loadSub('Iterator.zip')([[1], [2]], { mode: zipMode })
          expect(zipped.next()).toEqual({ value: [1, 2], done: false })
          expect(zipped.next()).toEqual({ value: undefined, done: true })
          expect(zipped.next()).toEqual({ value: undefined, done: true })
        },
      )
      it('closes remaining sources at shortest exhaustion and stays completed after return', () => {
        let closed = 0
        function* values() {
          try {
            yield 1
            yield 2
          } finally {
            closed += 1
          }
        }
        const zip = loadSub('Iterator.zip')
        expect(Array.from(zip([values(), [3]]))).toEqual([[1, 3]])
        expect(closed).toBe(1)
        const zipped = zip([values(), [3, 4]])
        zipped.next()
        expect(zipped.return()).toEqual({ value: undefined, done: true })
        expect(zipped.next()).toEqual({ value: undefined, done: true })
        expect(closed).toBe(2)
      })
      it.each([0, false, null, undefined])(
        'preserves falsy next failures (%s) while closing other sources',
        failure => {
          let closed = 0
          function* values() {
            try {
              yield 1
              yield 2
            } finally {
              closed += 1
            }
          }
          const source = {
            [Symbol.iterator]() {
              return this
            },
            next() {
              throw failure
            },
          }
          const zipped = loadSub('Iterator.zip')([values(), source])
          let caught = false
          try {
            zipped.next()
          } catch (error) {
            caught = true
            expect(error).toBe(failure)
          }
          expect(caught).toBe(true)
          expect(closed).toBe(1)
          expect(zipped.next().done).toBe(true)
        },
      )
      it.each([0, false, null, undefined])(
        'preserves falsy return failures (%s) and closes every source',
        failure => {
          const closed: string[] = []
          function source(name: string, thrown: unknown) {
            return {
              [Symbol.iterator]() {
                return this
              },
              next() {
                return { value: 1, done: false }
              },
              return() {
                closed.push(name)
                throw thrown
              },
            }
          }
          const zipped = loadSub('Iterator.zip')([
            source('first', new Error('secondary failure')),
            source('second', failure),
          ])
          zipped.next()
          let caught = false
          try {
            zipped.return()
          } catch (error) {
            caught = true
            expect(error).toBe(failure)
          }
          expect(caught).toBe(true)
          expect(closed).toEqual(['second', 'first'])
          expect(zipped.next().done).toBe(true)
        },
      )
      it('does not close exhausted sources when later strict validation fails', () => {
        let closed = 0
        const exhausted = {
          [Symbol.iterator]() {
            return this
          },
          next() {
            return { value: undefined, done: true }
          },
          return() {
            closed += 1
            return { value: undefined, done: true }
          },
        }
        expect(() =>
          Array.from(
            loadSub('Iterator.zip')([[], exhausted, [1]], { mode: 'strict' }),
          ),
        ).toThrow()
        expect(closed).toBe(0)
      })

      it('consumes short zip padding once and fills the remaining positions', () => {
        const reads: string[] = []
        const padding = {
          *[Symbol.iterator]() {
            reads.push('padding:start')
            yield 'missing'
            reads.push('padding:done')
          },
        }
        const result = loadSub('Iterator.zip')([[], [1, 2], []], {
          get mode() {
            reads.push('mode')
            return 'longest'
          },
          get padding() {
            reads.push('padding')
            return padding
          },
        })
        expect(reads).toEqual([
          'mode',
          'padding',
          'padding:start',
          'padding:done',
        ])
        expect(Array.from(result)).toEqual([
          ['missing', 1, undefined],
          ['missing', 2, undefined],
        ])
      })
      it('reads keyed padding only for included enumerable sources in key order', () => {
        const reads: string[] = []
        const sources = {
          get first() {
            expect(this).toBe(sources)
            reads.push('source:first')
            return []
          },
          omitted: undefined,
          second: [1],
        }
        const result = loadSub('Iterator.zipKeyed')(sources, {
          mode: 'longest',
          padding: {
            get first() {
              reads.push('first')
              return 'missing'
            },
            get omitted() {
              throw new Error('unused padding')
            },
            get second() {
              reads.push('second')
              return 0
            },
          },
        })
        expect(reads).toEqual(['source:first', 'first', 'second'])
        expect(Array.from(result)).toEqual([{ first: 'missing', second: 1 }])
      })
      it('finishes empty and equal strict sources without a padding row', () => {
        const zip = loadSub('Iterator.zip')
        expect(Array.from(zip([[], []], { mode: 'longest' }))).toEqual([])
        expect(Array.from(zip([[1], [2]], { mode: 'strict' }))).toEqual([
          [1, 2],
        ])
        expect(() => Array.from(zip([[], [2]], { mode: 'strict' }))).toThrow()
      })

      it('defaults missing keyed padding to undefined', () => {
        const zip = loadSub('Iterator.zipKeyed')
        expect(
          Array.from(
            zip({ count: [1, 2], word: ['first'] }, { mode: 'longest' }),
          ),
        ).toEqual([
          { count: 1, word: 'first' },
          { count: 2, word: undefined },
        ])
      })

      it('closes opened keyed sources when a later source cannot be iterated', () => {
        const closed: string[] = []
        const throwOnOpen = new Error('source unavailable')
        const first = {
          next: () => ({ done: false, value: 1 }),
          return() {
            closed.push('first')
            return { done: true }
          },
        }
        const later = {
          [Symbol.iterator]() {
            throw throwOnOpen
          },
        }
        const zip = loadSub('Iterator.zipKeyed')
        expect(() => zip({ first, later })).toThrow(throwOnOpen)
        expect(closed).toEqual(['first'])
      })

      it('closes keyed sources in reverse order when reading padding fails', () => {
        const closed: string[] = []
        const readError = new Error('padding unavailable')
        function source(name: string) {
          return {
            next: () => ({ done: false, value: name }),
            return() {
              closed.push(name)
              if (name === 'second') {
                throw new Error('cleanup failed')
              }
              return { done: true }
            },
          }
        }
        const zip = loadSub('Iterator.zipKeyed')
        expect(() =>
          zip(
            { first: source('first'), second: source('second') },
            {
              mode: 'longest',
              padding: {
                get first() {
                  throw readError
                },
              },
            },
          ),
        ).toThrow(readError)
        expect(closed).toEqual(['second', 'first'])
      })

      it('rejects an invalid keyed mode before opening sources', () => {
        const zip = loadSub('Iterator.zipKeyed')
        const sources = {
          get entry() {
            throw new Error('source should never be read')
          },
        }
        expect(() => zip(sources, { mode: 'unknown' })).toThrow(
          expect.objectContaining({ name: 'TypeError' }),
        )
        expect(() => Reflect.construct(zip, [sources])).toThrow(
          expect.objectContaining({ name: 'TypeError' }),
        )
      })

      it('zips keyed sources with padding while ignoring undefined sources', () => {
        const zip = loadSub('Iterator.zipKeyed')
        expect(
          Array.from(
            zip(
              { number: [1, 2], word: ['first'], ignored: undefined },
              { mode: 'longest', padding: { word: 'missing' } },
            ),
          ),
        ).toEqual([
          { number: 1, word: 'first' },
          { number: 2, word: 'missing' },
        ])
      })
    })
  },
)

it.skipIf(skip).each(['concat', 'from', 'zip', 'zipKeyed'])(
  'installs Iterator.%s when its static method is absent',
  name => {
    const constructor: object = require(
      path.join(pkgPath, 'Iterator', 'implementation.js'),
    )
    const shim: () => unknown = require(
      path.join(pkgPath, `Iterator.${name}`, 'shim.js'),
    )
    const descriptor = Object.getOwnPropertyDescriptor(constructor, name)
    try {
      expect(Reflect.deleteProperty(constructor, name)).toBe(true)
      const installed = shim()
      expect(Object.getOwnPropertyDescriptor(constructor, name)).toEqual({
        configurable: true,
        enumerable: false,
        value: expect.any(Function),
        writable: true,
      })
      expect(Reflect.get(constructor, name)).toBe(installed)
      expect(shim()).toBe(installed)
    } finally {
      if (descriptor) {
        Object.defineProperty(constructor, name, descriptor)
      } else {
        Reflect.deleteProperty(constructor, name)
      }
    }
  },
)

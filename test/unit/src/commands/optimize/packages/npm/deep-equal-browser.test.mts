/**
 * @file Parity tests for the deep-equal override's portable (non-node) export
 *   branch — src/commands/optimize/packages/npm/deep-equal/package/index.js. The main suites
 *   (deep-equal.test.mts, deep-equal-types.test.mts) load the override through
 *   the `node` export condition, which delegates to the portable implementation.
 *   This file loads package/index.js
 *   DIRECTLY so the hand-rolled algorithm — the branch that historically pulled
 *   in the es-shims micro-deps (which-typed-array, which-collection, is-regex,
 *   object-is, …) — is exercised. It pins behavior across every type path so a
 *   zero-dependency rewrite (inlining the subset of each shim that is actually
 *   used) can be verified to preserve semantics.
 */

import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

type DeepEqual = (a: unknown, b: unknown, options?: unknown) => boolean

const { eco, pkgPath, skip, sockRegPkgName } = setupNpmPackageTest(
  import.meta.url,
  { package: 'deep-equal' },
)

function loadDeepEqual(): DeepEqual {
  if (skip) {
    return () => false
  }
  return require(path.join(pkgPath, 'package', 'index.js'))
}

const deepEqual = loadDeepEqual()

function loose(a: unknown, b: unknown): boolean {
  return deepEqual(a, b)
}

function strict(a: unknown, b: unknown): boolean {
  return deepEqual(a, b, { strict: true })
}

function makeArguments(): IArguments {
  // isArguments needs a genuine arguments exotic object; a rest array is not
  // one.
  // oxlint-disable-next-line prefer-rest-params -- needs a real arguments
  return arguments
}

describe(`${eco} > ${sockRegPkgName} (portable branch)`, { skip }, () => {
  it('compares bytes from array-backed Buffer implementations', () => {
    class ArrayBackedBuffer {
      readonly length: number
      readonly [index: number]: number

      constructor(bytes: number[]) {
        this.length = bytes.length
        Object.assign(this, bytes)
      }

      copy(target: number[]) {
        Object.assign(target, this.slice())
      }

      slice() {
        return Array.from(this)
      }

      static isBuffer(value: unknown) {
        return value instanceof ArrayBackedBuffer
      }
    }

    const original = new ArrayBackedBuffer([2, 3])
    expect(strict(original, new ArrayBackedBuffer([2, 3]))).toBe(true)
    expect(strict(original, new ArrayBackedBuffer([2, 4]))).toBe(false)
    expect(strict(original, new ArrayBackedBuffer([2]))).toBe(false)
    expect(loose(original, { 0: 2, 1: 3, length: 2 })).toBe(false)
  })

  describe('primitives', () => {
    it('equal numbers and strings', () => {
      expect(loose(1, 1)).toBe(true)
      expect(strict(1, 1)).toBe(true)
      expect(loose('a', 'a')).toBe(true)
      expect(loose(1, 2)).toBe(false)
    })

    it('NaN: strict via Object.is, loose via ==', () => {
      expect(strict(NaN, NaN)).toBe(true)
      expect(loose(NaN, NaN)).toBe(false)
    })

    it('signed zero: strict distinguishes, loose does not', () => {
      expect(loose(0, -0)).toBe(true)
      expect(strict(0, -0)).toBe(false)
    })

    it('loose cross-type coercion', () => {
      expect(loose(1, '1')).toBe(true)
      expect(strict(1, '1')).toBe(false)
      expect(loose(undefined, undefined)).toBe(true)
      // Upstream deep-equal short-circuits `is(actual, expected)` before any
      // type check, so strict(undefined, undefined) is true — same as the
      // node-branch (index.cjs) and upstream inspect-js/node-deep-equal.
      expect(strict(undefined, undefined)).toBe(true)
    })
  })

  describe('plain objects and arrays', () => {
    it('equal objects, including different key order', () => {
      expect(loose({ a: [2, 3], b: [4] }, { a: [2, 3], b: [4] })).toBe(true)
      expect(loose({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
      expect(strict({ a: 1 }, { a: 1 })).toBe(true)
    })

    it('unequal objects and arrays', () => {
      expect(loose({ a: 1 }, { a: 2 })).toBe(false)
      expect(loose({ a: 1 }, { a: 1, b: 2 })).toBe(false)
      expect(loose([1, 2, 3], [1, 2, 3])).toBe(true)
      expect(loose([1, 2, 3], [1, 2])).toBe(false)
    })

    it('arrays vs objects differ', () => {
      expect(loose([], {})).toBe(false)
    })
  })

  describe('prototype (strict only)', () => {
    it('different prototypes are unequal under strict', () => {
      expect(strict(Object.create(null), {})).toBe(false)
      expect(loose(Object.create(null), {})).toBe(true)
    })
  })

  describe('Dates', () => {
    it('equal and unequal timestamps', () => {
      expect(loose(new Date(1234), new Date(1234))).toBe(true)
      expect(loose(new Date(1234), new Date(5678))).toBe(false)
      expect(strict(new Date(1234), new Date(1234))).toBe(true)
    })
  })

  describe('RegExps', () => {
    it('compares source and flags', () => {
      expect(loose(/abc/g, /abc/g)).toBe(true)
      expect(loose(/abc/g, /abc/i)).toBe(false)
      expect(loose(/abc/, /abd/)).toBe(false)
    })
  })

  describe('Maps', () => {
    it('equal maps regardless of insertion order', () => {
      expect(
        loose(
          new Map([
            ['a', 1],
            ['b', 2],
          ]),
          new Map([
            ['b', 2],
            ['a', 1],
          ]),
        ),
      ).toBe(true)
    })

    it('unequal maps', () => {
      expect(loose(new Map([['a', 1]]), new Map([['a', 2]]))).toBe(false)
      expect(loose(new Map([['a', 1]]), new Map())).toBe(false)
    })

    it('object keys compared by deep equality', () => {
      expect(
        loose(new Map([[{ k: 1 }, 'v']]), new Map([[{ k: 1 }, 'v']])),
      ).toBe(true)
    })
  })

  describe('Sets', () => {
    it('equal and unequal sets', () => {
      // Intentionally unsorted to verify order-independent equality.
      // oxlint-disable-next-line socket/sort-set-args -- unsorted
      expect(loose(new Set([1, 2, 3]), new Set([3, 2, 1]))).toBe(true)
      expect(loose(new Set([1, 2]), new Set([1, 2, 3]))).toBe(false)
    })

    it('object members compared by deep equality', () => {
      expect(loose(new Set([{ a: 1 }]), new Set([{ a: 1 }]))).toBe(true)
    })
  })

  describe('TypedArrays', () => {
    it('same kind and contents are equal', () => {
      expect(loose(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(
        true,
      )
      expect(loose(new Int32Array([1, 2]), new Int32Array([1, 2]))).toBe(true)
      expect(
        loose(new Float64Array([1.5, 2.5]), new Float64Array([1.5, 2.5])),
      ).toBe(true)
    })

    it('different kind is unequal even with same values', () => {
      expect(loose(new Uint8Array([1, 2]), new Int8Array([1, 2]))).toBe(false)
    })

    it('different contents or length is unequal', () => {
      expect(loose(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(
        false,
      )
      expect(loose(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(
        false,
      )
    })

    it('BigInt typed arrays', () => {
      expect(
        loose(new BigInt64Array([1n, 2n]), new BigInt64Array([1n, 2n])),
      ).toBe(true)
      expect(
        loose(new BigInt64Array([1n, 2n]), new BigInt64Array([1n, 3n])),
      ).toBe(false)
    })
  })

  describe('ArrayBuffers', () => {
    it('compares byte contents', () => {
      const a = new Uint8Array([1, 2, 3]).buffer
      const b = new Uint8Array([1, 2, 3]).buffer
      const c = new Uint8Array([1, 2, 4]).buffer
      expect(loose(a, b)).toBe(true)
      expect(loose(a, c)).toBe(false)
    })
  })

  describe('arguments objects', () => {
    it('arguments equal to arguments, not to arrays', () => {
      const make = makeArguments as (...rest: number[]) => IArguments
      expect(loose(make(1, 2, 3), make(1, 2, 3))).toBe(true)
      expect(loose(make(1, 2, 3), [1, 2, 3])).toBe(false)
    })
  })

  describe('Errors', () => {
    it('compares name and message', () => {
      expect(loose(new Error('boom'), new Error('boom'))).toBe(true)
      expect(loose(new Error('boom'), new Error('bang'))).toBe(false)
      expect(loose(new TypeError('x'), new Error('x'))).toBe(false)
    })
  })

  it('matches loose null collection entries without losing object matches', () => {
    const leftMap = new Map<unknown, unknown>([
      [null, 'entry'],
      [{ key: 1 }, 2],
    ])
    const rightMap = new Map<unknown, unknown>([
      [{ key: 1 }, 2],
      [undefined, 'entry'],
    ])
    expect(loose(leftMap, rightMap)).toBe(true)
    expect(strict(leftMap, rightMap)).toBe(false)
    const leftSet = new Set<unknown>().add(null).add({ key: 1 })
    const rightSet = new Set<unknown>().add({ key: 1 }).add(undefined)
    expect(loose(leftSet, rightSet)).toBe(true)
    expect(strict(leftSet, rightSet)).toBe(false)
  })

  it('reads corresponding object values in descending key order', () => {
    const events: string[] = []
    function createValue(label: string) {
      return {
        get a() {
          events.push(`${label}:a`)
          return 1
        },
        get z() {
          events.push(`${label}:z`)
          return 2
        },
      }
    }
    expect(loose(createValue('left'), createValue('right'))).toBe(true)
    expect(events).toEqual(['left:z', 'right:z', 'left:a', 'right:a'])
  })

  describe('circular references', () => {
    it('handles self-referential structures without overflow', () => {
      const a: Record<string, unknown> = { foo: 1 }
      a['self'] = a
      const b: Record<string, unknown> = { foo: 1 }
      b['self'] = b
      expect(loose(a, b)).toBe(true)
    })
  })
})

function sharedBuffer(bytes: number[]) {
  const buffer = new SharedArrayBuffer(bytes.length)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

describe(
  'portable equality with encoded and mismatched values',
  { skip },
  () => {
    it('checks SharedArrayBuffer byte values and lengths', () => {
      const fixture = sharedBuffer([1, 4, 9])
      expect(strict(fixture, sharedBuffer([1, 4, 9]))).toBe(true)
      expect(strict(fixture, sharedBuffer([1, 5, 9]))).toBe(false)
      expect(strict(fixture, sharedBuffer([1, 4]))).toBe(false)
      expect(strict(fixture, new Uint8Array([1, 4, 9]).buffer)).toBe(false)
      expect(loose(new ArrayBuffer(3), new ArrayBuffer(4))).toBe(false)
    })

    it('checks both the key and the value of each pending map entry', () => {
      expect(
        loose(
          new Map([[{ id: 1 }, 'entry']]),
          new Map([[{ id: 1 }, 'different']]),
        ),
      ).toBe(false)
      expect(
        loose(new Map([[{ id: 1 }, 'entry']]), new Map([[{ id: 2 }, 'entry']])),
      ).toBe(false)
      expect(
        loose(
          new Map<unknown, unknown>([
            [1, 'a'],
            [2, 'b'],
          ]),
          new Map<unknown, unknown>([
            ['1', 'a'],
            ['3', 'b'],
          ]),
        ),
      ).toBe(false)
      expect(loose(new Map([[null, 1]]), new Map([[undefined, 2]]))).toBe(false)
    })

    it('keeps distinct object keys and loose primitive set members apart', () => {
      expect(loose(new Set([{ id: 1 }]), new Set([{ id: 2 }]))).toBe(false)
      expect(loose(new Set([1, 2]), new Set(['1', '3']))).toBe(false)
      expect(loose({ left: 'entry' }, { right: 'entry' })).toBe(false)
    })
  },
)

describe(
  'portable equality with boxed values and iterable keys',
  { skip },
  () => {
    it('distinguishes boxed BigInts from boxed symbols', () => {
      const value = Symbol('same')
      expect(strict(Object(42n), Object(42n))).toBe(true)
      expect(strict(Object(42n), Object(value))).toBe(false)
      expect(strict(Object(value), Object(value))).toBe(true)
    })

    it('matches distinct but structurally equal map keys to the corresponding values', () => {
      const sequence = new Map([
        [{ id: 'fixture' }, { marker: 'first' }],
        [{ id: 'fixture' }, { marker: 'second' }],
      ])
      const reordered = new Map(
        [...sequence]
          .toReversed()
          .map(([key, value]) => [{ ...key }, { ...value }]),
      )
      expect(strict(sequence, reordered)).toBe(true)
      expect(
        strict(sequence, new Map([[{ id: 'fixture' }, { marker: 'second' }]])),
      ).toBe(false)
    })
  },
)

describe('portable equality with custom object brands', { skip }, () => {
  it.each([
    ['String', Object('')],
    ['Number', Object(1)],
    ['Boolean', Object(true)],
    ['Symbol', Object(Symbol('fixture'))],
    ['BigInt', Object(1n)],
  ] as const)('requires a boxed %s even when labels match', (tag, value) => {
    const labeled = Object.defineProperty({}, Symbol.toStringTag, {
      value: tag,
    })
    expect(loose(value, labeled)).toBe(false)
    expect(loose(labeled, value)).toBe(false)
  })

  it('distinguishes boxed types with a shared custom label', () => {
    const tagged = (value: object) =>
      Object.defineProperty(value, Symbol.toStringTag, { value: 'fixture' })
    expect(loose(tagged(Object(1)), tagged(Object(1)))).toBe(true)
    expect(loose(tagged(Object(1)), tagged(Object(true)))).toBe(false)
    expect(loose(tagged(Object(1)), tagged({}))).toBe(false)
  })

  it('keeps different display tags unequal for the same typed array type', () => {
    const original = new Uint8Array([1])
    const custom = new Uint8Array([1])
    Object.defineProperty(custom, Symbol.toStringTag, { value: 'fixture' })
    expect(loose(original, custom)).toBe(false)
    expect(strict(original, custom)).toBe(false)
  })

  it.each([
    ['Date', new Date(1234)],
    ['RegExp', /pattern/u],
    ['Error', new Error('example')],
    ['Array', []],
    ['ArrayBuffer', new ArrayBuffer(0)],
    ['SharedArrayBuffer', new SharedArrayBuffer(0)],
  ] as const)(
    'requires actual %s instances even when another object has the same label',
    (brand, value) => {
      const label = { [Symbol.toStringTag]: brand }
      expect(Object.prototype.toString.call(label)).toBe(
        Object.prototype.toString.call(value),
      )
      expect(loose(value, label)).toBe(false)
      expect(loose(label, value)).toBe(false)
    },
  )
})

it.skipIf(skip)(
  'rejects non-objects and spoofed tags when checking native object types',
  () => {
    const brands: {
      isDate: (value: unknown) => boolean
      isRegex: (value: unknown) => boolean
      isArrayBuffer: (value: unknown) => boolean
      isSharedArrayBuffer: (value: unknown) => boolean
      whichCollection: (value: unknown) => string | undefined
    } = require(
      path.join(pkgPath, 'package', 'external', 'natives', 'index.js'),
    )
    const tagged = (tag: string) => ({ [Symbol.toStringTag]: tag })
    for (const value of [null, 'text', 42, Symbol('value')]) {
      expect(brands.isDate(value)).toBe(false)
      expect(brands.isRegex(value)).toBe(false)
      expect(brands.isArrayBuffer(value)).toBe(false)
      expect(brands.isSharedArrayBuffer(value)).toBe(false)
      expect(brands.whichCollection(value)).toBeUndefined()
    }
    expect(brands.isDate(tagged('Date'))).toBe(false)
    expect(brands.isRegex(tagged('RegExp'))).toBe(false)
    expect(brands.isArrayBuffer(tagged('ArrayBuffer'))).toBe(false)
    expect(brands.isSharedArrayBuffer(tagged('SharedArrayBuffer'))).toBe(false)
    expect(brands.whichCollection(tagged('Set'))).toBeUndefined()
  },
)

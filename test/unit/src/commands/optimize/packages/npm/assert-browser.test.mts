/**
 * @file Parity tests for the assert override's portable (non-node) export
 *   branch — src/commands/optimize/packages/npm/assert/package/build/assert.js. The main suite
 *   (assert.test.mts) loads the override through the `node` export condition,
 *   which resolves to a thin node:assert re-export (index.js). This file loads
 *   package/build/assert.js DIRECTLY so the hand-maintained port — the branch a
 *   bundler/browser receives, which carries the inlined natives + the vendored
 *   browser-safe util shim that replaced the runtime deps — is exercised. Each
 *   case mirrors node:assert behavior the port must preserve.
 */

import path from 'node:path'
import { inspect } from 'node:util'

import { describe, expect, it, vi } from 'vitest'

import { getErrorMessageOr } from '../../../../../../../src/utils/errors.mts'
import { createNpmFallbackLoader } from '../../../../../../utils/npm-fallback.mts'
import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const { eco, pkgPath, skip, sockRegPkgName } = setupNpmPackageTest(
  import.meta.url,
  { package: 'assert' },
)

interface AssertModule {
  (value: unknown, message?: string): void
  AssertionError: new (options: {
    actual?: unknown
    expected?: unknown
    message?: string
    operator?: string
  }) => Error
  ok: (value: unknown, message?: string) => void
  equal: (actual: unknown, expected: unknown) => void
  strictEqual: (actual: unknown, expected: unknown) => void
  notStrictEqual: (actual: unknown, expected: unknown) => void
  notDeepStrictEqual: (actual: unknown, expected: unknown) => void
  notDeepEqual: (actual: unknown, expected: unknown) => void
  notEqual: (actual: unknown, expected: unknown) => void
  deepEqual: (actual: unknown, expected: unknown) => void
  deepStrictEqual: (actual: unknown, expected: unknown) => void
  throws: (fn: () => void, expected?: unknown) => void
  doesNotThrow: (fn: () => void, expected?: unknown) => void
  rejects: (
    input: Promise<unknown> | (() => Promise<unknown>),
    expected?: unknown,
    message?: string,
  ) => Promise<void>
  doesNotReject: (
    input: Promise<unknown> | (() => Promise<unknown>),
    expected?: unknown,
  ) => Promise<void>
  fail: (message?: string) => void
  ifError: (value: unknown) => void
  match: (value: string, pattern: RegExp, message?: string | Error) => void
  doesNotMatch: (
    value: string,
    pattern: RegExp,
    message?: string | Error,
  ) => void
}

function loadPort(): AssertModule {
  if (skip) {
    return (() => {}) as unknown as AssertModule
  }
  return require(path.join(pkgPath, 'package', 'build', 'assert.js'))
}

const assert = loadPort()

function isAssertionError(fn: () => void): boolean {
  try {
    fn()
    return false
  } catch (e) {
    return e instanceof Error && e.name === 'AssertionError'
  }
}

describe(`${eco} > ${sockRegPkgName} (portable branch)`, { skip }, () => {
  it('AssertionError is an Error subclass', () => {
    expect(assert.AssertionError.prototype instanceof Error).toBe(true)
  })

  it('ok / assert: truthy passes, falsy throws AssertionError', () => {
    expect(() => assert.ok(true)).not.toThrow()
    expect(() => assert(1)).not.toThrow()
    expect(isAssertionError(() => assert.ok(false))).toBe(true)
    expect(isAssertionError(() => assert(0))).toBe(true)
  })

  it('equal (loose) vs strictEqual', () => {
    expect(() => assert.equal(1, '1')).not.toThrow()
    expect(isAssertionError(() => assert.strictEqual(1, '1'))).toBe(true)
    expect(() => assert.strictEqual(1, 1)).not.toThrow()
    expect(() => assert.notStrictEqual(1, '1')).not.toThrow()
  })

  it('deepStrictEqual across object / Date / Map / TypedArray', () => {
    expect(() =>
      assert.deepStrictEqual({ a: [1, 2] }, { a: [1, 2] }),
    ).not.toThrow()
    expect(() => assert.deepStrictEqual(new Date(1), new Date(1))).not.toThrow()
    expect(() =>
      assert.deepStrictEqual(new Map([['a', 1]]), new Map([['a', 1]])),
    ).not.toThrow()
    expect(() =>
      assert.deepStrictEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])),
    ).not.toThrow()
    expect(
      isAssertionError(() => assert.deepStrictEqual({ a: 1 }, { a: 2 })),
    ).toBe(true)
  })

  it('throws / doesNotThrow', () => {
    expect(() =>
      assert.throws(() => {
        throw new TypeError('boom')
      }, TypeError),
    ).not.toThrow()
    expect(isAssertionError(() => assert.throws(() => {}))).toBe(true)
    expect(() => assert.doesNotThrow(() => {})).not.toThrow()
  })

  it('fail / ifError, with a non-empty message', () => {
    let message = ''
    try {
      assert.fail('forced failure')
    } catch (e) {
      message = getErrorMessageOr(e, '')
    }
    expect(message).toBe('forced failure')
    expect(() => assert.ifError(undefined)).not.toThrow()
    expect(isAssertionError(() => assert.ifError(new Error('e')))).toBe(true)
  })
})

describe(
  `${eco} > ${sockRegPkgName} portable error reporting`,
  { skip },
  () => {
    it('preserves actual, expected and operator for a multiline object mismatch', () => {
      const actual = {
        a: { name: 'actual', version: 1 },
        tags: ['one', 'two'],
        long: Array.from({ length: 20 }, (_, i) => ({ i, value: 'actual' })),
      }
      const expected = {
        a: { name: 'expected', version: 1 },
        tags: ['one', 'two', 'three'],
        long: Array.from({ length: 28 }, (_, i) => ({ i, value: 'expected' })),
      }
      expect(() => assert.deepStrictEqual(actual, expected)).toThrow(
        expect.objectContaining({
          actual,
          expected,
          operator: 'deepStrictEqual',
        }),
      )
      expect(() => assert.deepStrictEqual(actual, expected)).toThrow(
        /actual[\s\S]*expected/u,
      )
    })

    it('keeps the operator and generated-message state for equal-looking distinct values', () => {
      const left = { name: Symbol('same') }
      const right = { name: Symbol('same') }
      expect(() => assert.deepStrictEqual(left, right)).toThrow(
        expect.objectContaining({
          actual: left,
          expected: right,
          operator: 'deepStrictEqual',
          generatedMessage: true,
        }),
      )
    })

    it('reports missing inputs and validators of the wrong type', () => {
      expect(() => Reflect.apply(assert.strictEqual, null, [1])).toThrow(
        expect.objectContaining({ code: 'ERR_MISSING_ARGS' }),
      )
      expect(() => Reflect.apply(assert.throws, null, [1, TypeError])).toThrow(
        expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }),
      )
      expect(() =>
        assert.throws(() => {
          throw new Error('failure')
        }, 42),
      ).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    })

    it('exposes the underlying stack and custom message for a failed ifError check', () => {
      const failure = Object.assign(new Error('network unavailable'), {
        code: 'FIXTURE_ERROR',
      })
      expect(() => assert.ifError(failure)).toThrow(
        expect.objectContaining({
          actual: failure,
          operator: 'ifError',
          stack: expect.stringContaining('network unavailable'),
        }),
      )
    })
  },
)

describe(
  `${eco} > ${sockRegPkgName} portable comparison details`,
  { skip },
  () => {
    it.each([
      [
        'floating-point typed arrays',
        new Float64Array([1.5, -0]),
        new Float64Array([1.5, 0]),
      ],
      [
        'null and undefined in sets',
        new Set([null, 2]),
        new Set([undefined, 2]),
      ],
      [
        'null and undefined map keys',
        new Map([[null, 'leaf']]),
        new Map([[undefined, 'leaf']]),
      ],
    ] as const)(
      'compares %s using loose equivalence only',
      (_name, actual, expected) => {
        expect(() => assert.deepEqual(actual, expected)).not.toThrow()
        expect(() => assert.deepStrictEqual(actual, expected)).toThrow(
          assert.AssertionError,
        )
      },
    )

    it.each([
      ['float values', new Float32Array([1]), new Float32Array([2])],
      ['float lengths', new Float32Array([1]), new Float32Array([1, 2])],
      ['typed array sizes', new Uint8Array([1]), new Uint8Array([1, 2])],
      [
        'missing sparse entries',
        Array.from([0, 1]),
        Object.assign(Array(2), { 1: 1 }),
      ],
      ['non-numeric map keys', new Map([['none', 1]]), new Map([[1, 1]])],
      [
        'same-description symbols',
        new Set([Symbol('entry')]),
        new Set([Symbol('entry')]),
      ],
    ] as const)('rejects differing %s', (_name, actual, expected) => {
      expect(() => assert.deepEqual(actual, expected)).toThrow(
        assert.AssertionError,
      )
    })

    it('compares enumerable symbols without giving hidden symbols a value', () => {
      const key = Symbol('key')
      const hidden = Symbol('hidden')
      const actual = Object.defineProperty({ [key]: 1 }, hidden, {
        value: 'internal',
      })
      expect(() => assert.deepStrictEqual(actual, { [key]: 1 })).not.toThrow()
      expect(() =>
        assert.deepStrictEqual(actual, { [key]: 1, [hidden]: 'internal' }),
      ).toThrow(assert.AssertionError)
      expect(() => assert.deepStrictEqual({}, { [key]: 1 })).toThrow(
        assert.AssertionError,
      )
    })

    it('rejects extra enumerable symbols even when other symbol keys match', () => {
      const shared = Symbol('shared')
      const additional = Symbol('additional')

      expect(() =>
        assert.deepStrictEqual(
          { [shared]: 1 },
          { [shared]: 1, [additional]: 2 },
        ),
      ).toThrow(assert.AssertionError)
    })

    it('distinguishes an additional sparse array entry from a hole', () => {
      const left = [0, 1, 2, 3, 4]
      const right = [...left]
      Reflect.deleteProperty(left, '1')
      Reflect.deleteProperty(left, '3')
      Reflect.deleteProperty(right, '1')

      expect(() => assert.deepStrictEqual(left, right)).toThrow(
        assert.AssertionError,
      )
    })

    it('checks whether a shared symbol key is enumerable on both inputs', () => {
      const key = Symbol('fixture')
      const visible = { [key]: 1 }
      const hidden = Object.defineProperty({}, key, { value: 1 })
      expect(() => assert.deepStrictEqual(visible, hidden)).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepStrictEqual(hidden, visible)).toThrow(
        assert.AssertionError,
      )
    })

    it('matches loose undefined collection entries against null in either order', () => {
      expect(() =>
        assert.deepEqual(new Map([[undefined, 1]]), new Map([[null, 1]])),
      ).not.toThrow()
      expect(() =>
        assert.deepEqual(new Set([undefined]), new Set([null])),
      ).not.toThrow()
    })

    it('rejects different values on structurally equal object keys', () => {
      const actual = new Map([[{ name: 'fixture' }, 'first']])
      const expected = new Map([[{ name: 'fixture' }, 'second']])
      expect(() => assert.deepStrictEqual(actual, expected)).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepEqual(actual, expected)).toThrow(
        assert.AssertionError,
      )
    })

    it('identifies boxed primitives and byte ranges when comparing inputs', () => {
      expect(() => assert.deepStrictEqual(Object(1n), Object(1n))).not.toThrow()
      expect(() => assert.deepStrictEqual(Object(1n), Object(2n))).toThrow(
        assert.AssertionError,
      )
      const key = Symbol('boxed')
      expect(() =>
        assert.deepStrictEqual(Object(key), Object(key)),
      ).not.toThrow()
      expect(() =>
        assert.deepStrictEqual(Object(key), Object(Symbol('boxed'))),
      ).toThrow(assert.AssertionError)
      const first = Uint8Array.from([0, 2, 3]).subarray(1)
      const second = Uint8Array.from([2, 3, 4]).subarray(0, 2)
      expect(() => assert.deepStrictEqual(first, second)).not.toThrow()
      expect(() => assert.deepStrictEqual(first.buffer, second.buffer)).toThrow(
        assert.AssertionError,
      )
    })

    it('renders error differences without including the original call stacks', () => {
      const actual = Object.assign(new Error('first message'), {
        code: 'FIRST',
      })
      const expected = Object.assign(new Error('second message'), {
        code: 'SECOND',
      })
      actual.stack = 'FIRST_PRIVATE_STACK_FRAME'
      expected.stack = 'SECOND_PRIVATE_STACK_FRAME'
      const error = new assert.AssertionError({
        actual,
        expected,
        operator: 'deepStrictEqual',
      })
      expect(error.message).toContain('first message')
      expect(error.message).toContain('second message')
      expect(error.message).not.toMatch(/PRIVATE_STACK_FRAME/u)
      expect(String(error)).toContain('AssertionError [ERR_ASSERTION]')
      expect(inspect(error)).toContain('ERR_ASSERTION')
    })

    it('preserves the first mismatch marker in a short colored terminal diff', () => {
      const getColorDepth = vi.fn(() => 8)
      const stderr = vi.spyOn(process, 'stderr', 'get').mockReturnValue(
        Object.create(process.stderr, {
          columns: { value: 80 },
          getColorDepth: { value: getColorDepth },
          isTTY: { value: true },
        }),
      )
      try {
        const first = new assert.AssertionError({
          actual: 'same-prefix-x',
          expected: 'same-prefix-y',
          operator: 'strictEqual',
        })
        expect(first.message).toContain('\x1b[32m+ actual')
        expect(first.message).toMatch(/\n\s+\^$/u)
        getColorDepth.mockReturnValue(1)
        const second = new assert.AssertionError({
          actual: 'same-prefix-x',
          expected: 'same-prefix-y',
          operator: 'strictEqual',
        })
        expect(second.message).not.toContain('\x1b[')
      } finally {
        stderr.mockRestore()
      }
    })

    it('reports failed negative comparisons and bounds the loose diagnostic', () => {
      const values = Array.from({ length: 120 }, (_, i) => ({
        index: i,
        label: `entry-${i}`,
      }))
      expect(() =>
        assert.notDeepStrictEqual(values, structuredClone(values)),
      ).toThrow(
        expect.objectContaining({
          operator: 'notDeepStrictEqual',
          message: expect.stringContaining('entry-0'),
        }),
      )
      expect(() =>
        assert.notDeepEqual(values, structuredClone(values)),
      ).toThrow(
        expect.objectContaining({ message: expect.stringMatching(/\.\.\.$/u) }),
      )
      expect(() => assert.notStrictEqual(values, values)).toThrow(
        /not to be reference-equal/u,
      )
      expect(() => assert.notEqual(1, '1')).toThrow(
        expect.objectContaining({ operator: '!=' }),
      )
    })

    it('rejects missing options, empty validators, and ambiguous error messages', () => {
      expect(() => Reflect.construct(assert.AssertionError, [null])).toThrow(
        expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }),
      )
      const message = 'duplicate'
      const raise = () => {
        throw new Error(message)
      }
      expect(() => assert.throws(raise, {})).toThrow(
        expect.objectContaining({ code: 'ERR_INVALID_ARG_VALUE' }),
      )
      expect(() => assert.throws(raise, message)).toThrow(
        expect.objectContaining({ code: 'ERR_AMBIGUOUS_ARGUMENT' }),
      )
      expect(() => assert.ifError(42)).toThrow(/unwanted exception: 42/u)
    })
  },
)

function diagnostic(frames: readonly number[]) {
  return {
    failure: Object.assign(new Error('invalid item'), {
      stack: [
        'Error: invalid item',
        ...frames.map(frame => `  at frame ${frame}`),
      ].join('\n'),
    }),
  }
}

describe(
  `${eco} > ${sockRegPkgName} portable mismatch diagnostics`,
  { skip },
  () => {
    it.each([
      ['actual', [1, 2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6], /\+\s+at frame 7/u],
      [
        'expected',
        [1, 2, 3, 4, 5, 6],
        [1, 2, 3, 4, 5, 6, 7],
        /-\s+at frame 7/u,
      ],
      [
        'nearby',
        [0, 1, 2, 3, 4, 5, 6],
        [9, 1, 2, 3, 8, 5, 6],
        /\+\s+at frame 4[\s\S]*-\s+at frame 8/u,
      ],
      [
        'distant',
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
        [9, 1, 2, 3, 4, 5, 6, 7, 0, 9],
        /Lines skipped/u,
      ],
    ] as const)(
      'shows the %s difference with neighboring context',
      (_name, actual, expected, detail) => {
        expect(() =>
          assert.strictEqual(diagnostic(actual), diagnostic(expected)),
        ).toThrow(detail)
      },
    )

    it('bounds a long equal-looking diff and identifies a reference mismatch', () => {
      const failure = Object.assign(new Error('invalid item'), {
        stack: Array.from(
          { length: 40 },
          (_, index) => `  at frame ${index}`,
        ).join('\n'),
      })
      expect(() => assert.strictEqual({ failure }, { failure })).toThrow(
        expect.objectContaining({
          message: expect.stringMatching(
            /identical but not reference-equal[\s\S]*\.\.\./u,
          ),
        }),
      )
      expect(() => assert.strictEqual({ a: 1 }, { a: 2 })).toThrow(
        'Expected "actual" to be reference-equal',
      )
      expect(() => assert.strictEqual(1, 2)).toThrow('1 !== 2')
    })

    it('retains a mismatch operator when custom text is absent', () => {
      const actual = 'A'.repeat(600)
      const expected = 'B'.repeat(600)
      expect(() => assert.equal(actual, expected)).toThrow(
        expect.objectContaining({
          actual,
          expected,
          operator: '==',
          message: expect.stringMatching(/A+\.\.\. == "B+\.\.\./u),
        }),
      )
      expect(() => assert.deepEqual({ count: 1 }, { count: 2 })).toThrow(
        'Expected values to be loosely deep-equal',
      )
      expect(() => assert.fail()).toThrow(
        expect.objectContaining({ message: 'Failed', generatedMessage: true }),
      )
    })

    it.each([
      'deepEqual',
      'deepStrictEqual',
      'equal',
      'notDeepEqual',
      'notDeepStrictEqual',
      'notEqual',
      'notStrictEqual',
    ] as const)('reports a missing expected value in %s', method => {
      expect(() => Reflect.apply(assert[method], null, [1])).toThrow(
        expect.objectContaining({ code: 'ERR_MISSING_ARGS' }),
      )
    })

    it('passes the original error to predicate validators', () => {
      const original = new TypeError('invalid item')
      const fail = () => {
        throw original
      }
      expect(() =>
        assert.throws(fail, (error: unknown) => error === original),
      ).not.toThrow()
      expect(() => assert.throws(fail, () => false)).toThrow(original)
      expect(() =>
        assert.throws(fail, new TypeError('invalid item')),
      ).not.toThrow()
      expect(() =>
        Reflect.apply(assert.doesNotThrow, null, [
          fail,
          { message: 'invalid item' },
        ]),
      ).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    })
  },
)

describe(`${eco} > ${sockRegPkgName} assertion failures`, { skip }, () => {
  it('explains a primitive throw against an object validator and an invalid constructor call', () => {
    const thrownSymbol = Symbol('fixture')
    expect(() =>
      assert.throws(
        () => {
          throw thrownSymbol
        },
        { message: 'fixture' },
      ),
    ).toThrow(
      expect.objectContaining({
        actual: thrownSymbol,
        operator: 'throws',
      }),
    )
    expect(() =>
      Reflect.apply(assert.AssertionError, undefined, [{ message: 'fixture' }]),
    ).toThrow(TypeError)
  })
})

describe(
  `${eco} > ${sockRegPkgName} portable container comparisons`,
  { skip },
  () => {
    it('compares dates, regex flags and signed zero using strict semantics', () => {
      expect(() =>
        assert.deepStrictEqual(new Date(333), new Date(334)),
      ).toThrow(assert.AssertionError)
      expect(() => assert.deepStrictEqual(/scan/g, /scan/i)).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepStrictEqual([-0], [0])).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepEqual([-0], [0])).not.toThrow()
    })

    it('compares sparse arrays and shared buffers by their entries', () => {
      const left = new SharedArrayBuffer(3)
      const right = new SharedArrayBuffer(3)
      new Uint8Array(left).set([1, 2, 3])
      new Uint8Array(right).set([1, 2, 3])
      expect(() => assert.deepStrictEqual(left, right)).not.toThrow()
      new Uint8Array(right)[2] = 4
      expect(() => assert.deepStrictEqual(left, right)).toThrow(
        assert.AssertionError,
      )
      const sparse = Object.assign(Array(5), {
        4: 'tail',
        '': 1,
        '00000000001': 2,
      })
      expect(() =>
        assert.deepStrictEqual(sparse, Object.assign(Array(5), sparse)),
      ).not.toThrow()
      expect(() =>
        assert.deepStrictEqual(
          sparse,
          Object.assign(Array(5), sparse, { '': 2 }),
        ),
      ).toThrow(assert.AssertionError)
    })
  },
)

it.skipIf(skip)(
  'reports assertion failures in a browser without Node process globals',
  () => {
    const load = createNpmFallbackLoader({ disabledPaths: [] })
    const port: AssertModule = load(
      path.join(pkgPath, 'package/build/assert.js'),
    )
    expect(() => port.strictEqual('same-prefix-x', 'same-prefix-y')).toThrow(
      expect.objectContaining({
        code: 'ERR_ASSERTION',
        message: expect.stringContaining('same-prefix-x'),
      }),
    )
  },
)

it.skipIf(skip)(
  'accepts legacy fail arguments with a browser console warning',
  () => {
    const load = createNpmFallbackLoader({
      disabledPaths: [],
      setupScript: `console.warn = (...args) => { Error.prototype.warning = args; }`,
    })
    const port: AssertModule = load(
      path.join(pkgPath, 'package/build/assert.js'),
    )
    expect(() => Reflect.apply(port.fail, null, [1, 2])).toThrow(
      expect.objectContaining({
        actual: 1,
        expected: 2,
        operator: '!=',
      }),
    )
    expect(load.errors.Error.prototype).toMatchObject({
      warning: [
        expect.stringContaining('deprecated'),
        'DeprecationWarning',
        'DEP0094',
      ],
    })
  },
)

it.skipIf(skip)(
  'distinguishes an unexpected exception, an ambiguous argument and a mismatched validator',
  () => {
    const raised = new TypeError('invalid argument')
    function throwError() {
      throw raised
    }
    expect(() => assert.doesNotThrow(throwError, 'custom message')).toThrow(
      /Got unwanted exception: custom message/u,
    )
    expect(() =>
      assert.throws(() => {
        throw 'duplicate'
      }, 'duplicate'),
    ).toThrow(expect.objectContaining({ code: 'ERR_AMBIGUOUS_ARGUMENT' }))
    expect(() =>
      Reflect.apply(assert.throws, null, [
        throwError,
        'not a validator',
        'custom text',
      ]),
    ).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => assert.throws(throwError, RangeError)).toThrow(raised)
    expect(() => assert.ifError(new TypeError())).toThrow(
      'unwanted exception: TypeError',
    )
  },
)

it.skipIf(skip)(
  'keeps explicit errors and distinguishes invalid match arguments',
  () => {
    const failure = new Error('unexpected format')
    expect(() => assert.match('unknown', /^package:/u, failure)).toThrow(
      failure,
    )
    expect(() =>
      Reflect.apply(assert.match, null, ['package:app', 'package:']),
    ).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => Reflect.apply(assert.match, null, [42, /^package:/u])).toThrow(
      expect.objectContaining({
        code: 'ERR_ASSERTION',
        generatedMessage: true,
        message: expect.stringContaining('Received type number'),
      }),
    )
  },
)

it.skipIf(skip)(
  'keeps circular structures and nested values readable in assertion errors',
  () => {
    const circular = { self: {} }
    circular.self = circular
    const value = {
      bytes: [1n],
      callback: Math.abs,
      circular,
      date: new Date('2020-01-01T00:00:00.000Z'),
      nested: { a: { b: { c: { array: [], object: {} } } } },
      nil: null,
    }
    expect(() => assert.ifError(value)).toThrow(
      expect.objectContaining({
        actual: value,
        message: expect.stringMatching(
          /1n[\s\S]*Function: abs[\s\S]*Circular \*1[\s\S]*2020-01-01[\s\S]*\[Array\][\s\S]*\[Object\][\s\S]*null/u,
        ),
      }),
    )
  },
)

describe('portable assertion property matchers', { skip }, () => {
  const failure = Object.assign(new TypeError('invalid manifest'), {
    code: 'ERR_MANIFEST',
  })
  function raise() {
    throw failure
  }

  it('uses the matching text in a property diff for an error with a different code', () => {
    const expected = { message: /invalid manifest/u, code: 'ERR_CONFIG' }
    expect(() => assert.throws(raise, expected)).toThrow(
      expect.objectContaining({
        actual: failure,
        expected,
        operator: 'throws',
        message: expect.stringMatching(/ERR_MANIFEST[\s\S]*ERR_CONFIG/u),
      }),
    )
  })

  it('retains a caller message when an expected error property is missing', () => {
    const expected = { package: 'fixture' }
    expect(() =>
      Reflect.apply(assert.throws, null, [
        raise,
        expected,
        'reading the manifest',
      ]),
    ).toThrow(
      expect.objectContaining({
        actual: failure,
        expected,
        operator: 'throws',
        message: 'reading the manifest',
      }),
    )
  })

  it('uses unambiguous string messages as labels for missing exceptions', () => {
    expect(() => assert.throws(() => {}, 'reading the manifest')).toThrow(
      'Missing expected exception: reading the manifest',
    )
  })
})

describe('portable async assertions', { skip }, () => {
  it('matches a rejection passed directly or returned by a callback', async () => {
    const error = new TypeError('invalid manifest')
    await expect(
      assert.rejects(Promise.reject(error), TypeError),
    ).resolves.toBeUndefined()
    await expect(
      assert.rejects(() => Promise.reject(error), /invalid manifest/u),
    ).resolves.toBeUndefined()
    await expect(
      assert.rejects(() => Promise.reject(error), RangeError),
    ).rejects.toBe(error)
  })

  it('includes the expected constructor and custom message for a missing rejection', async () => {
    await expect(
      assert.rejects(Promise.resolve(), TypeError, 'loading manifest'),
    ).rejects.toMatchObject({
      code: 'ERR_ASSERTION',
      message: 'Missing expected rejection (TypeError): loading manifest',
      operator: 'rejects',
    })
  })

  it('reports unexpected rejections and propagates errors outside the matcher', async () => {
    const error = new TypeError('invalid manifest')
    await expect(
      assert.doesNotReject(() => Promise.resolve()),
    ).resolves.toBeUndefined()
    await expect(
      assert.doesNotReject(() => Promise.reject(error), 'loading manifest'),
    ).rejects.toThrow(/Got unwanted rejection: loading manifest/u)
    await expect(
      assert.doesNotReject(() => Promise.reject(error), RangeError),
    ).rejects.toBe(error)
  })

  it('reports invalid synchronous inputs and callback return values', async () => {
    await expect(
      Reflect.apply(assert.rejects, null, [5]),
    ).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    await expect(
      Reflect.apply(assert.rejects, null, [() => 5]),
    ).rejects.toMatchObject({ code: 'ERR_INVALID_RETURN_VALUE' })
    await expect(
      Reflect.apply(assert.rejects, null, [() => ({})]),
    ).rejects.toMatchObject({ code: 'ERR_INVALID_RETURN_VALUE' })
  })
})

describe('portable assertion diagnostics', { skip }, () => {
  it('keeps the error code in its string representation and summarizes inspected inputs', () => {
    const failure = new assert.AssertionError({
      actual: { nested: { value: 123 } },
      expected: { nested: { value: 456 } },
      message: 'different values',
      operator: 'deepStrictEqual',
    })
    expect(String(failure)).toBe(
      'AssertionError [ERR_ASSERTION]: different values',
    )
    expect(inspect(failure)).toContain('different values')
  })

  it('bounds large loose-equality diagnostics and retains the original value', () => {
    const value = 'x'.repeat(1500)
    expect(() => assert.notEqual(value, value)).toThrow(
      expect.objectContaining({
        actual: value,
        expected: value,
        message: expect.stringMatching(/x+\.\.\.$/u),
      }),
    )
    expect(() => assert.ifError('invalid manifest')).toThrow(
      /ifError got unwanted exception:.*invalid manifest/u,
    )
  })
})

describe('portable assertions with long stack diagnostics', { skip }, () => {
  it.each([
    [
      'has extra frames',
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      [0, 1, 2, 3, 4],
      /\+\s+at frame 9/u,
    ],
    [
      'omits frames',
      [0, 1, 2, 3, 4],
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      /-\s+at frame 9/u,
    ],
    [
      'shares a long tail',
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      [10, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      /\+\s+at frame 0[\s\S]*-\s+at frame 10/u,
    ],
  ])(
    'preserves the mismatch when the actual value %s',
    (_scenario, actual, expected, difference) => {
      expect(() =>
        assert.strictEqual(diagnostic(actual), diagnostic(expected)),
      ).toThrow(
        expect.objectContaining({
          message: expect.stringContaining('Lines skipped'),
        }),
      )
      expect(() =>
        assert.strictEqual(diagnostic(actual), diagnostic(expected)),
      ).toThrow(difference)
    },
  )

  it.each([3, 5])(
    'marks extra frames after %i shared stack frames on either side of the diff',
    frameCount => {
      const short = diagnostic(
        Array.from({ length: frameCount }, (_, index) => index),
      )
      const long = diagnostic(
        Array.from({ length: frameCount + 2 }, (_, index) => index),
      )
      const lastSharedFrame = `at frame ${frameCount - 1}`
      long.failure.stack = long.failure.stack?.replace(
        `${lastSharedFrame}\n`,
        `${lastSharedFrame} }\n`,
      )

      for (const [actual, expected, marker] of [
        [short, long, '-'],
        [long, short, '+'],
      ] as const) {
        expect(() => assert.strictEqual(actual, expected)).toThrow(
          expect.objectContaining({
            message: expect.stringContaining(
              `    ${lastSharedFrame} }\n${marker}   at frame ${frameCount}`,
            ),
          }),
        )
      }
    },
  )

  it('aligns shared frames whose only difference is a trailing comma', () => {
    const actual = diagnostic([0, 1, 2])
    const expected = diagnostic([0, 1, 3])
    expected.failure.stack = expected.failure.stack?.replace(
      'at frame 1\n',
      'at frame 1,\n',
    )

    expect(() => assert.strictEqual(actual, expected)).toThrow(
      '\n    at frame 1\n+   at frame 2 }\n-   at frame 3 }',
    )
  })

  it('truncates a long reference-equality failure while retaining the original object', () => {
    const value = diagnostic(Array.from({ length: 50 }, (_, index) => index))
    expect(() => assert.notStrictEqual(value, value)).toThrow(
      expect.objectContaining({
        actual: value,
        expected: value,
        message: expect.stringMatching(/reference-equal[\s\S]*\.\.\./u),
      }),
    )
  })

  it('limits both sides of a large mismatch', () => {
    const frames = Array.from({ length: 50 }, (_, index) => index)
    expect(() =>
      assert.strictEqual(
        diagnostic(frames),
        diagnostic(frames.map(frame => frame + 100)),
      ),
    ).toThrow(
      expect.objectContaining({
        message: expect.stringMatching(
          /Lines skipped[\s\S]*at frame 0[\s\S]*at frame 100[\s\S]*\.\.\./u,
        ),
      }),
    )
  })
})

describe('portable error diagnostics for invalid arguments', { skip }, () => {
  function errorCodes() {
    const {
      codes,
    }: {
      codes: Record<string, new (...args: unknown[]) => TypeError>
    } = require(path.join(pkgPath, 'package/build/internal/errors.js'))
    return codes
  }

  it.each([
    [
      'first argument',
      'not null',
      'The first argument must not be of type null',
    ],
    [
      'settings.timeout',
      ['number'],
      'The "settings.timeout" property must be of type number',
    ],
    [
      'value',
      ['number', 'string'],
      'The "value" argument must be one of type number or string',
    ],
    [
      'value',
      ['number', 'string', 'boolean'],
      'The "value" argument must be one of type number, string, or boolean',
    ],
  ])('formats invalid argument types for %s', (name, expected, prefix) => {
    const InvalidArgument = errorCodes()['ERR_INVALID_ARG_TYPE']!
    const failure = new InvalidArgument(name, expected, Symbol('received'))
    expect(failure).toMatchObject({
      code: 'ERR_INVALID_ARG_TYPE',
      message: prefix + '. Received type symbol',
    })
  })

  it('accepts a supplied reason and truncates a huge invalid value', () => {
    const InvalidValue = errorCodes()['ERR_INVALID_ARG_VALUE']!
    const failure = new InvalidValue(
      'encoding',
      'a'.repeat(200),
      'is unsupported',
    )
    expect(failure).toMatchObject({
      code: 'ERR_INVALID_ARG_VALUE',
      message: expect.stringMatching(
        /^The argument 'encoding' is unsupported\. Received "a+\.\.\.$/u,
      ),
    })
    expect(failure.message).toHaveLength(
      "The argument 'encoding' is unsupported. Received ".length + 131,
    )
  })

  it.each([
    [['source'], 'The "source" argument must be specified'],
    [
      ['source', 'target'],
      'The "source" and "target" arguments must be specified',
    ],
  ] as const)('formats the missing argument list %j', (args, message) => {
    const MissingArgs = errorCodes()['ERR_MISSING_ARGS']!
    expect(new MissingArgs(...args)).toMatchObject({
      code: 'ERR_MISSING_ARGS',
      message,
    })
  })

  it('reports the primitive returned by an invalid async assertion callback', async () => {
    await expect(
      Reflect.apply(assert.rejects, undefined, [() => undefined]),
    ).rejects.toMatchObject({
      code: 'ERR_INVALID_RETURN_VALUE',
      message: expect.stringContaining('got type undefined'),
    })
  })

  it('names the required inputs when a portable assertion has too few arguments', () => {
    expect(() => Reflect.apply(assert.strictEqual, null, [1])).toThrow(
      'The "actual" and "expected" arguments must be specified',
    )
  })

  it('lists all three missing input names', () => {
    const MissingArgs = errorCodes()['ERR_MISSING_ARGS']!
    expect(new MissingArgs('source', 'target', 'options')).toMatchObject({
      code: 'ERR_MISSING_ARGS',
      message:
        'The "source", "target", and "options" arguments must be specified',
    })
  })
})

describe(
  'portable assertions for unequal arrays and collections',
  { skip },
  () => {
    it.each([
      ['array properties', Object.assign([1, 2], { label: 'left' }), [1, 2]],
      [
        'typed array properties',
        Object.assign(new Uint8Array([3]), { label: 'left' }),
        new Uint8Array([3]),
      ],
      ['map sizes', new Map([['one', 1]]), new Map()],
      ['ordinary object key counts', { one: 1 }, { one: 1, two: 2 }],
      ['sparse array keys', Array(2), [1, 2]],
      ['error messages', new Error('one'), new Error('two')],
    ])('detects a mismatch in %s', (_name, actual, expected) => {
      expect(() => assert.deepStrictEqual(actual, expected)).toThrow(
        assert.AssertionError,
      )
    })

    it.each([
      ['a boxed primitive on the left', Object(1), 1],
      ['a boxed primitive on the right', 1, Object(1)],
      ['array and typed array tags', [1], new Uint8Array([1])],
      [
        'a map key with a different value',
        new Map([[null, 'first']]),
        new Map([[undefined, 'different']]),
      ],
      [
        'sets without matching loose members',
        new Set([1, 2]),
        new Set(['1', '3']),
      ],
    ])('detects a loose mismatch with %s', (_name, actual, expected) => {
      expect(() => assert.deepEqual(actual, expected)).toThrow(
        assert.AssertionError,
      )
    })

    it('still compares indexed array entries when a legacy engine cannot enumerate symbols', () => {
      const load = createNpmFallbackLoader({
        disabledPaths: ['Object.getOwnPropertySymbols'],
      })
      const port: AssertModule = load(
        path.join(pkgPath, 'package/build/assert.js'),
      )
      expect(() => port.deepStrictEqual(['first'], ['first'])).not.toThrow()
      expect(() => port.deepStrictEqual(['first'], ['different'])).toThrow(
        port.AssertionError,
      )
    })
  },
)

it
  .skipIf(skip)
  .each([['Reflect.construct'], ['Proxy'], ['Object.setPrototypeOf']])(
  'preserves the portable AssertionError prototype without %s',
  feature => {
    const load = createNpmFallbackLoader({ disabledPaths: [feature] })
    const port: AssertModule = load(
      path.join(pkgPath, 'package/build/assert.js'),
    )
    const failure = new port.AssertionError({
      actual: 1,
      expected: 2,
      operator: 'strictEqual',
    })
    expect(failure).toBeInstanceOf(port.AssertionError)
    expect(failure).toBeInstanceOf(load.errors.Error)
    expect(failure).toMatchObject({
      code: 'ERR_ASSERTION',
      actual: 1,
      expected: 2,
      operator: 'strictEqual',
    })
    expect(failure.toString()).toContain('AssertionError [ERR_ASSERTION]')
  },
)

it
  .skipIf(skip)
  .each(['Reflect.construct', 'Proxy', 'Object.setPrototypeOf', 'Symbol'])(
  'preserves portable assertions without %s',
  feature => {
    const load = createNpmFallbackLoader({ disabledPaths: [feature] })
    const port: AssertModule = load(
      path.join(pkgPath, 'package/build/assert.js'),
    )
    const matchWithString = () =>
      Reflect.apply(port.match, undefined, ['value', 'pattern'])

    expect(matchWithString).toThrow(load.errors.TypeError)
    expect(matchWithString).toThrow(
      expect.objectContaining({
        code: 'ERR_INVALID_ARG_TYPE',
        message: expect.stringContaining('regexp'),
      }),
    )
    expect(() => port.deepStrictEqual([1], [1])).not.toThrow()
    expect(() => port.deepStrictEqual([1], [2])).toThrow(port.AssertionError)
  },
)

it.skipIf(skip)(
  'retains the failure message when inspecting an assertion',
  () => {
    const failure = new assert.AssertionError({
      actual: { nested: { name: 'actual' } },
      expected: { nested: { name: 'expected' } },
      operator: 'deepStrictEqual',
    })

    expect(typeof Reflect.get(failure, inspect.custom)).toBe('function')
    const rendered = inspect(failure, { depth: 0 })
    expect(rendered).toContain('AssertionError [ERR_ASSERTION]')
    expect(rendered).toContain('actual')
    expect(rendered).toContain('expected')
  },
)

describe(
  'portable assertions that render a shared multi-line value',
  { skip },
  () => {
    const frames = Array.from({ length: 40 }, (_, index) => index)

    it('retains the mismatch when distinct symbols have the same description', () => {
      const { failure: detail } = diagnostic(frames)
      const actual = { marker: Symbol('entry'), detail }
      const expected = { marker: Symbol('entry'), detail }
      expect(() => assert.deepStrictEqual(actual, expected)).toThrow(
        expect.objectContaining({
          actual,
          expected,
          message: expect.stringMatching(
            /identical but not reference-equal[\s\S]*\.\.\./u,
          ),
        }),
      )
    })

    it('truncates the diagnostic for distinct objects that compare equal', () => {
      const { failure: detail } = diagnostic(frames)
      const actual = { detail }
      const expected = { detail }
      expect(() => assert.notDeepStrictEqual(actual, expected)).toThrow(
        expect.objectContaining({
          actual,
          expected,
          message: expect.stringMatching(/strictly deep-equal[\s\S]*\.\.\./u),
        }),
      )
    })
  },
)

it.skipIf(skip).each(['notDeepEqual', 'notDeepStrictEqual'] as const)(
  'initializes portable comparison when %s is the first assertion',
  method => {
    const load = createNpmFallbackLoader({ disabledPaths: [] })
    const port: AssertModule = load(
      path.join(pkgPath, 'package/build/assert.js'),
    )
    expect(() => port[method]({ entry: 1 }, { entry: 2 })).not.toThrow()
    expect(() => port[method]({ entry: 1 }, { entry: 1 })).toThrow(
      port.AssertionError,
    )
  },
)

it.skipIf(skip)(
  'can match the properties of the first exception it handles',
  () => {
    const load = createNpmFallbackLoader({ disabledPaths: [] })
    const port: AssertModule = load(
      path.join(pkgPath, 'package/build/assert.js'),
    )
    const failure = Object.assign(new TypeError('invalid manifest'), {
      manifest: { version: 1 },
    })
    expect(() =>
      port.throws(
        () => {
          throw failure
        },
        { manifest: { version: 1 }, message: /manifest/u },
      ),
    ).not.toThrow()
  },
)

it.skipIf(skip)(
  'preserves a custom error and validates the regexp for match assertions',
  () => {
    const reason = new Error('manifest does not follow this naming convention')
    expect(() => assert.match('invalid', /^fixture-/u, reason)).toThrow(reason)
    expect(() =>
      assert.doesNotMatch('fixture-name', /^fixture-/u, reason),
    ).toThrow(reason)
    expect(() =>
      Reflect.apply(assert.match, null, ['fixture-name', '^fixture-']),
    ).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  },
)

describe('portable assertion collection identity', { skip }, () => {
  it('compares primitive sets independent of insertion order', () => {
    expect(() =>
      assert.deepStrictEqual(new Set([1, 'two']), new Set(['two', 1])),
    ).not.toThrow()
  })

  it.each([new Map(), new Set()])(
    'does not equate a plain object to a collection tagged as Object',
    collection => {
      Object.defineProperty(collection, Symbol.toStringTag, {
        value: 'Object',
      })
      const plain = { [Symbol.toStringTag]: 'Object' }

      expect(() => assert.deepEqual(plain, collection)).toThrow(
        assert.AssertionError,
      )
    },
  )
})

it.skipIf(skip)(
  'keeps portable assertion inspection available without bulk descriptor lookup',
  () => {
    const load = createNpmFallbackLoader({
      disabledPaths: [
        'Object.getOwnPropertyDescriptors',
        'Object.getOwnPropertySymbols',
      ],
    })
    const port: AssertModule = load(
      path.join(pkgPath, 'package/build/assert.js'),
    )
    const failure = new port.AssertionError({
      actual: 1,
      expected: 2,
      operator: 'strictEqual',
    })
    expect(inspect(failure)).toContain('1 !== 2')
  },
)

it.skipIf(skip)(
  'requires construction for portable assertion error types',
  () => {
    expect(() => Reflect.apply(assert.AssertionError, undefined, [{}])).toThrow(
      TypeError,
    )
    const { codes } = require(
      path.join(pkgPath, 'package/build/internal/errors.js'),
    )
    expect(() =>
      Reflect.apply(codes.ERR_INVALID_ARG_TYPE, undefined, [
        'input',
        'string',
        false,
      ]),
    ).toThrow(TypeError)
  },
)

it.skipIf(skip)('does not identify primitive values as boxed objects', () => {
  const { types } = require(
    path.join(pkgPath, 'package/external/node-util/index.js'),
  )
  expect(types.isBoxedPrimitive(3)).toBe(false)
  expect(types.isBoxedPrimitive(Object(3))).toBe(true)
})

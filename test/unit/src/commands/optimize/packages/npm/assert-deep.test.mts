/**
 * @file Deep-comparison, throwing, and edge-case tests for the assert package
 *   override — deepEqual/notDeepEqual/deepStrictEqual/notDeepStrictEqual,
 *   throws/doesNotThrow/ifError/fail/match/doesNotMatch, and edge cases. The
 *   basic assertion methods (AssertionError, ok, equal, strictEqual, …) live in
 *   assert.test.mts; both bind to the `assert` override. Tests ported from
 *   https://github.com/browserify/commonjs-assert/blob/c628adcf35900c423ae2c14914eab133cfe9f2ad/test/parallel/test-assert.js.
 */

import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: nodeAssert,
  pkgPath,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url, { package: 'assert' })

const implementations = [
  { name: 'Node export', assert: nodeAssert, rethrowsMismatch: false },
  {
    name: 'portable export',
    rethrowsMismatch: true,
    assert: skip
      ? undefined
      : require(path.join(pkgPath, 'package', 'build', 'assert.js')),
  },
]

describe.skipIf(skip).each(implementations)(
  `${eco} > ${sockRegPkgName} > deep ($name)`,
  testDeepAssertions,
)

function testDeepAssertions({
  assert,
  rethrowsMismatch,
}: (typeof implementations)[number]) {
  describe('deepEqual', () => {
    it('should pass for deeply equal objects', () => {
      expect(() => assert.deepEqual({ a: 1 }, { a: 1 })).not.toThrow()
      expect(() => assert.deepEqual([1, 2, 3], [1, 2, 3])).not.toThrow()
      expect(() => assert.deepEqual({ a: [1, 2] }, { a: [1, 2] })).not.toThrow()
    })

    it('should pass for loosely equal primitives', () => {
      expect(() => assert.deepEqual(1, '1')).not.toThrow()
      expect(() => assert.deepEqual(true, 1)).not.toThrow()
    })

    it('should throw for deeply inequal objects', () => {
      expect(() => assert.deepEqual({ a: 1 }, { a: 2 })).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepEqual([1, 2, 3], [1, 2, 4])).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepEqual({ a: 1 }, { b: 1 })).toThrow(
        assert.AssertionError,
      )
    })

    it('should handle null and undefined', () => {
      expect(() => assert.deepEqual(undefined, undefined)).not.toThrow()
      expect(() => assert.deepEqual(undefined, undefined)).not.toThrow()
      expect(() => assert.deepEqual(undefined, undefined)).not.toThrow()
    })

    it('should handle arrays', () => {
      expect(() => assert.deepEqual([], [])).not.toThrow()
      expect(() => assert.deepEqual([1], [1])).not.toThrow()
      expect(() => assert.deepEqual([1, 2, 3], [1, 2, 3])).not.toThrow()
      expect(() => assert.deepEqual([1], [2])).toThrow(assert.AssertionError)
      expect(() => assert.deepEqual([1, 2], [1])).toThrow(assert.AssertionError)
    })

    it('should handle nested objects', () => {
      expect(() =>
        assert.deepEqual({ a: { b: 1 } }, { a: { b: 1 } }),
      ).not.toThrow()
      expect(() => assert.deepEqual({ a: { b: 1 } }, { a: { b: 2 } })).toThrow(
        assert.AssertionError,
      )
    })

    it('should handle dates', () => {
      const date1 = new Date('2000-01-01')
      const date2 = new Date('2000-01-01')
      const date3 = new Date('2000-01-02')
      expect(() => assert.deepEqual(date1, date2)).not.toThrow()
      expect(() => assert.deepEqual(date1, date3)).toThrow(
        assert.AssertionError,
      )
    })

    it('should handle regexes', () => {
      expect(() => assert.deepEqual(/abc/, /abc/)).not.toThrow()
      expect(() => assert.deepEqual(/abc/i, /abc/i)).not.toThrow()
      expect(() => assert.deepEqual(/abc/, /abc/i)).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepEqual(/abc/, /def/)).toThrow(
        assert.AssertionError,
      )
    })

    it('should handle buffers', () => {
      if (typeof Buffer !== 'function') {
        return
      }

      const buf1 = Buffer.from('test')
      const buf2 = Buffer.from('test')
      const buf3 = Buffer.from('tset')
      expect(() => assert.deepEqual(buf1, buf2)).not.toThrow()
      expect(() => assert.deepEqual(buf1, buf3)).toThrow(assert.AssertionError)
    })
  })

  describe('notDeepEqual', () => {
    it('should pass for deeply inequal objects', () => {
      expect(() => assert.notDeepEqual({ a: 1 }, { a: 2 })).not.toThrow()
      expect(() => assert.notDeepEqual([1, 2, 3], [1, 2, 4])).not.toThrow()
      expect(() => assert.notDeepEqual({ a: 1 }, { b: 1 })).not.toThrow()
    })

    it('should throw for deeply equal objects', () => {
      expect(() => assert.notDeepEqual({ a: 1 }, { a: 1 })).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.notDeepEqual([1, 2, 3], [1, 2, 3])).toThrow(
        assert.AssertionError,
      )
    })
  })

  describe('deepStrictEqual', () => {
    it('should pass for deeply and strictly equal objects', () => {
      expect(() => assert.deepStrictEqual({ a: 1 }, { a: 1 })).not.toThrow()
      expect(() => assert.deepStrictEqual([1, 2, 3], [1, 2, 3])).not.toThrow()
    })

    it('should throw for loosely equal but strictly inequal objects', () => {
      expect(() => assert.deepStrictEqual({ a: 1 }, { a: '1' })).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.deepStrictEqual([1], ['1'])).toThrow(
        assert.AssertionError,
      )
    })

    it('should throw for null and undefined', () => {
      expect(() => assert.deepStrictEqual(null, undefined)).toThrow(
        assert.AssertionError,
      )
    })

    it('should handle primitives', () => {
      expect(() => assert.deepStrictEqual(1, 1)).not.toThrow()
      expect(() => assert.deepStrictEqual('test', 'test')).not.toThrow()
      expect(() => assert.deepStrictEqual(true, true)).not.toThrow()
      expect(() => assert.deepStrictEqual(1, '1')).toThrow(
        assert.AssertionError,
      )
    })
  })

  describe('notDeepStrictEqual', () => {
    it('should pass for deeply strict inequal objects', () => {
      expect(() =>
        assert.notDeepStrictEqual({ a: 1 }, { a: '1' }),
      ).not.toThrow()
      expect(() => assert.notDeepStrictEqual([1], ['1'])).not.toThrow()
    })

    it('should throw for deeply strict equal objects', () => {
      expect(() => assert.notDeepStrictEqual({ a: 1 }, { a: 1 })).toThrow(
        assert.AssertionError,
      )
      expect(() => assert.notDeepStrictEqual([1, 2], [1, 2])).toThrow(
        assert.AssertionError,
      )
    })
  })

  describe('throws', () => {
    it('should pass when function throws', () => {
      expect(() =>
        assert.throws(() => {
          throw new Error('test')
        }),
      ).not.toThrow()
    })

    it('should throw when function does not throw', () => {
      expect(() =>
        assert.throws(() => {
          // Does not throw
        }),
      ).toThrow(assert.AssertionError)
    })

    it('should validate error type', () => {
      expect(() =>
        assert.throws(() => {
          throw new TypeError('test')
        }, TypeError),
      ).not.toThrow()

      const unexpected = new TypeError('test')
      expect(() =>
        assert.throws(() => {
          throw unexpected
        }, RangeError),
      ).toThrow(rethrowsMismatch ? unexpected : assert.AssertionError)
    })

    it('should validate error message with regex', () => {
      expect(() =>
        assert.throws(() => {
          throw new Error('test message')
        }, /test/),
      ).not.toThrow()

      const unexpected = new Error('test message')
      expect(() =>
        assert.throws(() => {
          throw unexpected
        }, /other/),
      ).toThrow(rethrowsMismatch ? unexpected : assert.AssertionError)
    })

    it('should validate error message with regexp', () => {
      // A string second argument is the AMBIGUOUS_ARGUMENT message form; the
      // way to match an error message is a RegExp.
      expect(() =>
        assert.throws(() => {
          throw new Error('test message')
        }, /test message/),
      ).not.toThrow()
    })

    it('should validate error with function', () => {
      expect(() =>
        assert.throws(
          () => {
            throw new Error('test')
          },
          (err: unknown) => err instanceof Error,
        ),
      ).not.toThrow()
    })
  })

  describe('doesNotThrow', () => {
    it('should pass when function does not throw', () => {
      expect(() =>
        assert.doesNotThrow(() => {
          // Does not throw
        }),
      ).not.toThrow()
    })

    it('should throw when function throws', () => {
      expect(() =>
        assert.doesNotThrow(() => {
          throw new Error('test')
        }),
      ).toThrow()
    })

    it('rethrows when the thrown error does not match the filter', () => {
      // doesNotThrow only swallows errors matching the filter; a non-matching
      // error propagates to the caller.
      expect(() =>
        assert.doesNotThrow(() => {
          throw new TypeError('test')
        }, RangeError),
      ).toThrow(TypeError)
    })
  })

  describe('ifError', () => {
    it('does not throw for null or undefined', () => {
      if (assert.ifError) {
        expect(() => assert.ifError(undefined)).not.toThrow()
        expect(() => assert.ifError(undefined)).not.toThrow()
      }
    })

    it('throws for any other value, including falsy ones', () => {
      if (assert.ifError) {
        expect(() => assert.ifError(false)).toThrow(assert.AssertionError)
        expect(() => assert.ifError(0)).toThrow(assert.AssertionError)
        expect(() => assert.ifError('')).toThrow(assert.AssertionError)
      }
    })

    it('should throw for truthy values', () => {
      if (assert.ifError) {
        expect(() => assert.ifError(new Error('test'))).toThrow()
        expect(() => assert.ifError('error')).toThrow()
        expect(() => assert.ifError(1)).toThrow()
      }
    })
  })

  describe('fail', () => {
    it('should always throw', () => {
      if (assert.fail) {
        expect(() => assert.fail()).toThrow(assert.AssertionError)
        expect(() => assert.fail('test message')).toThrow(assert.AssertionError)
      }
    })

    it('should use custom message', () => {
      if (assert.fail) {
        expect(() => assert.fail('custom message')).toThrow('custom message')
      }
    })
  })

  describe('match', () => {
    it('should pass for matching string and regex', () => {
      if (assert.match) {
        expect(() => assert.match('test string', /test/)).not.toThrow()
        expect(() => assert.match('hello world', /world/)).not.toThrow()
      }
    })

    it('should throw for non-matching string and regex', () => {
      if (assert.match) {
        expect(() => assert.match('test string', /other/)).toThrow(
          assert.AssertionError,
        )
      }
    })
  })

  describe('doesNotMatch', () => {
    it('should pass for non-matching string and regex', () => {
      if (assert.doesNotMatch) {
        expect(() => assert.doesNotMatch('test string', /other/)).not.toThrow()
        expect(() => assert.doesNotMatch('hello', /world/)).not.toThrow()
      }
    })

    it('should throw for matching string and regex', () => {
      if (assert.doesNotMatch) {
        expect(() => assert.doesNotMatch('test string', /test/)).toThrow(
          assert.AssertionError,
        )
      }
    })
  })

  describe('edge cases', () => {
    it('should handle NaN', () => {
      expect(() => assert.deepStrictEqual(Number.NaN, Number.NaN)).not.toThrow()
      // strictEqual uses Object.is, so NaN is equal to NaN.
      expect(() => assert.strictEqual(Number.NaN, Number.NaN)).not.toThrow()
    })

    it('should handle +0 and -0', () => {
      // strictEqual / deepStrictEqual use Object.is, which separates signed zero.
      expect(() => assert.strictEqual(+0, -0)).toThrow(assert.AssertionError)
      expect(() => assert.deepStrictEqual(+0, -0)).toThrow(
        assert.AssertionError,
      )
    })

    it('should handle symbols', () => {
      if (typeof Symbol !== 'undefined') {
        const sym1 = Symbol('test')
        const sym2 = Symbol('test')
        expect(() => assert.strictEqual(sym1, sym1)).not.toThrow()
        expect(() => assert.strictEqual(sym1, sym2)).toThrow(
          assert.AssertionError,
        )
      }
    })

    it('should handle circular references', () => {
      const obj1: { a: number; self?: unknown | undefined } = { a: 1 }
      obj1.self = obj1
      const obj2: { a: number; self?: unknown | undefined } = { a: 1 }
      obj2.self = obj2
      expect(() => assert.deepEqual(obj1, obj2)).not.toThrow()
    })

    it('should handle sparse arrays', () => {
      const arr1 = [1, undefined, 3]
      const arr2 = [1, undefined, 3]
      expect(() => assert.deepEqual(arr1, arr2)).not.toThrow()
    })

    it('should handle boxed primitives', () => {
      expect(() => assert.deepEqual(new Number(1), new Number(1))).not.toThrow()
      expect(() =>
        assert.deepEqual(new String('test'), new String('test')),
      ).not.toThrow()
      expect(() =>
        assert.deepEqual(new Boolean(true), new Boolean(true)),
      ).not.toThrow()
    })

    it('should handle errors with custom properties', () => {
      const err1 = new Error('test') as Error & { code?: string | undefined }
      err1.code = 'ERR_TEST'
      const err2 = new Error('test') as Error & { code?: string | undefined }
      err2.code = 'ERR_TEST'
      expect(() => assert.deepEqual(err1, err2)).not.toThrow()
    })
  })
}

const symbolKey = Symbol('key')

describe.skipIf(skip).each(implementations)(
  `${eco} > ${sockRegPkgName} > compatibility ($name)`,
  testEdgeCases,
)

function testEdgeCases({ assert }: (typeof implementations)[number]) {
  it.each([
    {
      name: 'set insertion order',
      actual: new Set([{ name: 'one' }, { name: 'two' }]),
      expected: new Set([{ name: 'two' }, { name: 'one' }]),
    },
    {
      name: 'map keys and values',
      actual: new Map([[{ name: 'key' }, ['value']]]),
      expected: new Map([[{ name: 'key' }, ['value']]]),
    },
    {
      name: 'typed arrays',
      actual: new Uint16Array([0, 256]),
      expected: new Uint16Array([0, 256]),
    },
    {
      name: 'byte views over different backing stores',
      actual: new DataView(new Uint8Array([99, 0, 2]).buffer, 1),
      expected: new DataView(new Uint8Array([0, 2]).buffer),
    },
    {
      name: 'boxed strings',
      actual: Object('example'),
      expected: Object('example'),
    },
  ])('matches equal $name without coercing data', ({ actual, expected }) => {
    expect(() => assert.deepStrictEqual(actual, expected)).not.toThrow()
  })

  it.each([
    {
      name: 'set size',
      actual: new Set([1, 2]),
      expected: new Set([1]),
    },
    {
      name: 'set values',
      actual: new Set([{ name: 'one' }]),
      expected: new Set([{ name: 'two' }]),
    },
    {
      name: 'map values at equal keys',
      actual: new Map([[{ name: 'key' }, 'one']]),
      expected: new Map([[{ name: 'key' }, 'two']]),
    },
    {
      name: 'strict map key types',
      actual: new Map([[1, 'value']]),
      expected: new Map([['1', 'value']]),
    },
    {
      name: 'typed array content',
      actual: new Uint16Array([1, 256]),
      expected: new Uint16Array([1, 1]),
    },
    {
      name: 'typed array class',
      actual: new Uint8Array([1]),
      expected: new Uint16Array([1]),
    },
    {
      name: 'enumerable symbol values',
      actual: { [symbolKey]: 1 },
      expected: { [symbolKey]: 2 },
    },
    {
      name: 'object prototypes',
      actual: Object.assign(Object.create(null), { value: 1 }),
      expected: { value: 1 },
    },
    {
      name: 'boxed string values',
      actual: Object('one'),
      expected: Object('two'),
    },
  ])('reports a strict mismatch for $name', ({ actual, expected }) => {
    expect(() => assert.deepStrictEqual(actual, expected)).toThrow(
      assert.AssertionError,
    )
    expect(() => assert.notDeepStrictEqual(actual, expected)).not.toThrow()
  })

  it('permits primitive coercion in loose set and map comparisons', () => {
    expect(() =>
      assert.deepEqual(new Set([1, 2]), new Set(['2', '1'])),
    ).not.toThrow()
    expect(() =>
      assert.deepEqual(new Map([[false, 0]]), new Map([[0, '0']])),
    ).not.toThrow()
    expect(() =>
      assert.deepEqual(new Map([[false, 0]]), new Map([[0, '1']])),
    ).toThrow(assert.AssertionError)
  })

  it('checks Error attributes and regular expressions with an exception object', () => {
    const error = Object.assign(new TypeError('invalid entry'), {
      code: 'E_ENTRY',
    })
    const throwError = () => {
      throw error
    }
    expect(() =>
      assert.throws(throwError, { code: 'E_ENTRY', message: /invalid/ }),
    ).not.toThrow()
    expect(() =>
      assert.throws(throwError, { code: 'E_OTHER', message: /invalid/ }),
    ).toThrow(assert.AssertionError)
    expect(() =>
      assert.throws(throwError, { code: 'E_OTHER' }, 'custom mismatch'),
    ).toThrow('custom mismatch')
    expect(() => assert.throws(throwError, {})).toThrow(/empty/i)
  })

  it('handles promises and functions returning promises in rejects', async () => {
    await expect(
      assert.rejects(Promise.reject(new TypeError('bad')), TypeError),
    ).resolves.toBeUndefined()
    await expect(
      assert.rejects(async () => {
        throw new Error('failure')
      }, /fail/),
    ).resolves.toBeUndefined()
    await expect(
      assert.rejects(Promise.resolve('done'), TypeError),
    ).rejects.toThrow(/missing expected rejection/i)
    await expect(assert.rejects(() => 'not a promise')).rejects.toMatchObject({
      code: 'ERR_INVALID_RETURN_VALUE',
    })
    await expect(assert.rejects('not a promise')).rejects.toMatchObject({
      code: 'ERR_INVALID_ARG_TYPE',
    })
  })

  it('returns matching and unmatched rejections according to doesNotReject', async () => {
    const error = new RangeError('out of range')
    await expect(
      assert.doesNotReject(Promise.resolve(1)),
    ).resolves.toBeUndefined()
    await expect(
      assert.doesNotReject(Promise.reject(error), RangeError),
    ).rejects.toBeInstanceOf(assert.AssertionError)
    await expect(
      assert.doesNotReject(Promise.reject(error), TypeError),
    ).rejects.toBe(error)
  })

  it('treats strict aliases as strict and preserves explicitly supplied errors', () => {
    const message = new Error('user message')
    expect(() => assert.strict(true)).not.toThrow()
    expect(() => assert.strict.equal(1, '1')).toThrow(assert.AssertionError)
    expect(() => assert.strict.deepEqual({ value: 1 }, { value: '1' })).toThrow(
      assert.AssertionError,
    )
    expect(() => assert.ok()).toThrow('No value argument passed')
    expect(() => assert.ok(false, message)).toThrow(message)
    expect(() => assert.strictEqual(1, 2, message)).toThrow(message)
    expect(() => assert.fail(message)).toThrow(message)
  })
}

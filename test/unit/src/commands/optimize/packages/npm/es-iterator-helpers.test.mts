/**
 * @file Tests for es-iterator-helpers NPM package override. Ported 1:1 from
 *   upstream v1.3.2 (1a9241c3):
 *   https://github.com/es-shims/iterator-helpers/blob/1a9241c33779dce25110474feedb2c4a1b15c7ff/test/Iterator.js.
 */

import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { createNpmFallbackLoader } from '../../../../../../utils/npm-fallback.mts'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const { eco, pkgPath, skip, sockRegPkgName } = setupNpmPackageTest(
  import.meta.url,
)

const fallbackLoad = createNpmFallbackLoader({
  disabledPaths: [
    'Iterator',
    ...[
      'map',
      'filter',
      'take',
      'drop',
      'toArray',
      'forEach',
      'some',
      'every',
      'find',
      'reduce',
      'flatMap',
    ].map(name => `IteratorPrototype.${name}`),
  ],
})

function loadFallback(subPath: string) {
  const implementation = fallbackLoad(
    require.resolve(path.join(pkgPath, subPath, 'implementation.js')),
  )
  return subPath.includes('.prototype.')
    ? (receiver: unknown, ...args: unknown[]) =>
        Reflect.apply(implementation, receiver, args)
    : implementation
}

describe.each(['entry', 'fallback'])(
  `${eco} > ${sockRegPkgName} > %s`,
  { skip },
  mode => {
    function loadSub(subPath: string) {
      return skip
        ? undefined
        : mode === 'entry'
          ? require(path.join(pkgPath, subPath))
          : loadFallback(subPath)
    }
    const iteratorFrom = loadSub('Iterator.from')
    const iteratorMap = loadSub('Iterator.prototype.map')
    const iteratorFilter = loadSub('Iterator.prototype.filter')
    const iteratorTake = loadSub('Iterator.prototype.take')
    const iteratorDrop = loadSub('Iterator.prototype.drop')
    const iteratorToArray = loadSub('Iterator.prototype.toArray')
    const iteratorForEach = loadSub('Iterator.prototype.forEach')
    const iteratorSome = loadSub('Iterator.prototype.some')
    const iteratorEvery = loadSub('Iterator.prototype.every')
    const iteratorFind = loadSub('Iterator.prototype.find')
    const iteratorReduce = loadSub('Iterator.prototype.reduce')
    const iteratorFlatMap = loadSub('Iterator.prototype.flatMap')

    describe('Iterator.from', () => {
      it('is a function', { skip: !iteratorFrom }, () => {
        expect(typeof iteratorFrom).toBe('function')
      })

      it(
        'wraps an array iterator',
        { skip: !iteratorFrom || typeof Symbol === 'undefined' },
        () => {
          const iter = iteratorFrom([1, 2, 3])
          expect(iter.next()).toEqual({ value: 1, done: false })
          expect(iter.next()).toEqual({ value: 2, done: false })
          expect(iter.next()).toEqual({ value: 3, done: false })
          expect(iter.next().done).toBe(true)
        },
      )

      it(
        'wraps a string iterator',
        { skip: !iteratorFrom || typeof Symbol === 'undefined' },
        () => {
          const iter = iteratorFrom('abc')
          expect(iter.next()).toEqual({ value: 'a', done: false })
          expect(iter.next()).toEqual({ value: 'b', done: false })
          expect(iter.next()).toEqual({ value: 'c', done: false })
          expect(iter.next().done).toBe(true)
        },
      )
    })

    describe('Iterator.prototype.map', () => {
      it('maps values', { skip: !iteratorMap }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        const mapped = iteratorMap(iter, (x: number) => x * 2)
        expect(mapped.next()).toEqual({ value: 2, done: false })
        expect(mapped.next()).toEqual({ value: 4, done: false })
        expect(mapped.next()).toEqual({ value: 6, done: false })
        expect(mapped.next().done).toBe(true)
      })
    })

    describe('Iterator.prototype.filter', () => {
      it('filters values', { skip: !iteratorFilter }, () => {
        const arr = [1, 2, 3, 4, 5]
        const iter = arr[Symbol.iterator]()
        const filtered = iteratorFilter(iter, (x: number) => x % 2 === 0)
        expect(filtered.next()).toEqual({ value: 2, done: false })
        expect(filtered.next()).toEqual({ value: 4, done: false })
        expect(filtered.next().done).toBe(true)
      })
    })

    describe('Iterator.prototype.take', () => {
      it('takes first n values', { skip: !iteratorTake }, () => {
        const arr = [1, 2, 3, 4, 5]
        const iter = arr[Symbol.iterator]()
        const taken = iteratorTake(iter, 3)
        expect(taken.next()).toEqual({ value: 1, done: false })
        expect(taken.next()).toEqual({ value: 2, done: false })
        expect(taken.next()).toEqual({ value: 3, done: false })
        expect(taken.next().done).toBe(true)
      })
    })

    describe('Iterator.prototype.drop', () => {
      it('drops first n values', { skip: !iteratorDrop }, () => {
        const arr = [1, 2, 3, 4, 5]
        const iter = arr[Symbol.iterator]()
        const dropped = iteratorDrop(iter, 3)
        expect(dropped.next()).toEqual({ value: 4, done: false })
        expect(dropped.next()).toEqual({ value: 5, done: false })
        expect(dropped.next().done).toBe(true)
      })
    })

    describe('Iterator.prototype.toArray', () => {
      it('collects values into an array', { skip: !iteratorToArray }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        const result = iteratorToArray(iter)
        expect(result).toEqual([1, 2, 3])
      })
    })

    describe('Iterator.prototype.forEach', () => {
      it('calls callback for each value', { skip: !iteratorForEach }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        const results: number[] = []
        iteratorForEach(iter, (x: number) => {
          results.push(x)
        })
        expect(results).toEqual([1, 2, 3])
      })
    })

    describe('Iterator.prototype.some', () => {
      it('returns true when predicate matches', { skip: !iteratorSome }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        expect(iteratorSome(iter, (x: number) => x === 2)).toBe(true)
      })

      it(
        'returns false when predicate never matches',
        { skip: !iteratorSome },
        () => {
          const arr = [1, 2, 3]
          const iter = arr[Symbol.iterator]()
          expect(iteratorSome(iter, (x: number) => x === 4)).toBe(false)
        },
      )
    })

    describe('Iterator.prototype.every', () => {
      it('returns true when all match', { skip: !iteratorEvery }, () => {
        const arr = [2, 4, 6]
        const iter = arr[Symbol.iterator]()
        expect(iteratorEvery(iter, (x: number) => x % 2 === 0)).toBe(true)
      })

      it(
        'returns false when one does not match',
        { skip: !iteratorEvery },
        () => {
          const arr = [2, 3, 6]
          const iter = arr[Symbol.iterator]()
          expect(iteratorEvery(iter, (x: number) => x % 2 === 0)).toBe(false)
        },
      )
    })

    describe('Iterator.prototype.find', () => {
      it('finds a matching value', { skip: !iteratorFind }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        expect(iteratorFind(iter, (x: number) => x === 2)).toBe(2)
      })

      it('returns undefined when not found', { skip: !iteratorFind }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        expect(iteratorFind(iter, (x: number) => x === 4)).toBeUndefined()
      })
    })

    describe('Iterator.prototype.reduce', () => {
      it('reduces values with accumulator', { skip: !iteratorReduce }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        const sum = iteratorReduce(
          iter,
          (accumulator: number, x: number) => accumulator + x,
          0,
        )
        expect(sum).toBe(6)
      })
    })

    describe('Iterator.prototype.flatMap', () => {
      it('flat maps values', { skip: !iteratorFlatMap }, () => {
        const arr = [1, 2, 3]
        const iter = arr[Symbol.iterator]()
        const flatMapped = iteratorFlatMap(iter, (x: number) => [x, x * 10])
        const result = iteratorToArray
          ? iteratorToArray(flatMapped)
          : [...flatMapped]
        expect(result).toEqual([1, 10, 2, 20, 3, 30])
      })
    })
    describe('iterator lifecycle', () => {
      it('closes the source when a mapped iterator is returned early', () => {
        let closed = false
        function* values() {
          try {
            yield 1
            yield 2
          } finally {
            closed = true
          }
        }
        const mapped = iteratorMap(values(), (value: number) => value * 2)
        expect(mapped.next().value).toBe(2)
        expect(mapped.return()).toEqual({ value: undefined, done: true })
        expect(closed).toBe(true)
        expect(mapped.next().done).toBe(true)
      })

      it('closes the source and preserves a callback failure', () => {
        const failure = new Error('fixture callback failed')
        let closed = false
        function* values() {
          try {
            yield 1
            yield 2
          } finally {
            closed = true
          }
        }
        const mapped = iteratorMap(values(), () => {
          throw failure
        })
        expect(() => mapped.next()).toThrow(failure)
        expect(closed).toBe(true)
        expect(mapped.next().done).toBe(true)
      })

      it('passes monotonic indexes and stops visiting after a match', () => {
        const indexes: number[] = []
        expect(
          iteratorSome(
            [3, 5, 7][Symbol.iterator](),
            (value: number, index: number) => {
              indexes.push(index)
              return value === 5
            },
          ),
        ).toBe(true)
        expect(indexes).toEqual([0, 1])
      })

      it('reduces without an initial value and rejects empty input', () => {
        expect(
          iteratorReduce(
            [2, 3, 4][Symbol.iterator](),
            (sum: number, value: number) => sum + value,
          ),
        ).toBe(9)
        expect(() =>
          iteratorReduce([][Symbol.iterator](), (sum: number) => sum),
        ).toThrow()
      })

      it.each([
        'Iterator.prototype.map',
        'Iterator.prototype.filter',
        'Iterator.prototype.some',
        'Iterator.prototype.every',
        'Iterator.prototype.find',
        'Iterator.prototype.forEach',
        'Iterator.prototype.reduce',
        'Iterator.prototype.flatMap',
      ])('rejects a non-callable callback for %s', subPath => {
        expect(() => loadSub(subPath)([][Symbol.iterator](), 1)).toThrow()
      })

      it.each(['Iterator.prototype.take', 'Iterator.prototype.drop'])(
        'validates and truncates limits for %s',
        subPath => {
          const method = loadSub(subPath)
          expect(() => method([][Symbol.iterator](), -1)).toThrow()
          expect(() => method([][Symbol.iterator](), Number.NaN)).toThrow()
          expect(() =>
            method([][Symbol.iterator](), Number.NEGATIVE_INFINITY),
          ).toThrow()
          expect(
            Array.from(
              method([1, 2][Symbol.iterator](), Number.POSITIVE_INFINITY),
            ),
          ).toEqual(subPath.endsWith('take') ? [1, 2] : [])
          expect(Array.from(method([1, 2, 3][Symbol.iterator](), 1.9))).toEqual(
            subPath.endsWith('take') ? [1] : [2, 3],
          )
        },
      )
    })
  },
)

function fallbackFor(module: string) {
  return fallbackLoad(
    require.resolve(path.join(pkgPath, module, 'implementation.js')),
  )
}

describe(
  `${eco} > ${sockRegPkgName} iterator cleanup in fallback environments`,
  { skip },
  () => {
    it('closes both flat-map sources when the consumer leaves an active inner iterable', () => {
      const flatMap = fallbackFor('Iterator.prototype.flatMap')
      const closed: string[] = []
      function* outer() {
        try {
          yield 1
          yield 2
        } finally {
          closed.push('outer')
        }
      }
      function* inner() {
        try {
          yield 'first'
          yield 'second'
        } finally {
          closed.push('inner')
        }
      }
      const result = Reflect.apply(flatMap, outer(), [inner])
      expect(result.next()).toEqual({ value: 'first', done: false })
      expect(result.return()).toMatchObject({ done: true })
      expect(result.return()).toEqual({ value: undefined, done: true })
      expect(closed).toEqual(['inner', 'outer'])
    })

    it('closes the outer flat-map source when a mapper returns a primitive', () => {
      const flatMap = fallbackFor('Iterator.prototype.flatMap')
      let closed = false
      function* values() {
        try {
          yield 1
        } finally {
          closed = true
        }
      }
      expect(() => Reflect.apply(flatMap, values(), [0])).toThrow(
        expect.objectContaining({ name: 'TypeError' }),
      )
      expect(() =>
        Reflect.apply(flatMap, values(), [() => 'invalid']).next(),
      ).toThrow(expect.objectContaining({ name: 'TypeError' }))
      expect(closed).toBe(true)
    })

    it('closes the outer source before opening an inner iterator', () => {
      const flatMap = fallbackFor('Iterator.prototype.flatMap')
      let closed = false
      const outer = {
        next: () => ({ value: 1, done: false }),
        return() {
          closed = true
          return { value: 'outer cleanup', done: true }
        },
      }
      expect(Reflect.apply(flatMap, outer, [() => [1]]).return()).toEqual({
        value: undefined,
        done: true,
      })
      expect(closed).toBe(true)
    })

    it('validates concat arguments before opening any sources and opens later sources only when reached', () => {
      const concat = fallbackFor('Iterator.concat')
      let opened = 0
      const later = {
        [Symbol.iterator]() {
          opened++
          return ['later'][Symbol.iterator]()
        },
      }
      expect(() => Reflect.construct(concat, [])).toThrow(
        expect.objectContaining({ name: 'TypeError' }),
      )
      expect(() => concat(later, {})).toThrow(
        expect.objectContaining({ name: 'TypeError' }),
      )
      expect(opened).toBe(0)
      const result = concat(['first'], later)
      expect(result.next().value).toBe('first')
      expect(opened).toBe(0)
      expect(result.next().value).toBe('later')
      expect(opened).toBe(1)
      expect(result.next().done).toBe(true)
    })

    it('can return from concat before any input iterator is opened', () => {
      const concat = fallbackFor('Iterator.concat')
      let opened = false
      const input = {
        [Symbol.iterator]() {
          opened = true
          return ['entry'][Symbol.iterator]()
        },
      }
      const result = concat(input)
      expect(result.return()).toEqual({ done: true, value: undefined })
      expect(result.next()).toEqual({ done: true, value: undefined })
      expect(opened).toBe(false)
    })

    it('closes the active concat iterator on early return', () => {
      const concat = fallbackFor('Iterator.concat')
      let closed = false
      function* source() {
        try {
          yield 'entry'
        } finally {
          closed = true
        }
      }
      const stopped = concat(source())
      expect(stopped.next().value).toBe('entry')
      expect(stopped.return()).toEqual({ done: true, value: undefined })
      expect(closed).toBe(true)
    })

    it('reports concat errors from malformed or failing iterators', () => {
      const concat = fallbackFor('Iterator.concat')
      expect(() => concat({ [Symbol.iterator]: () => null }).next()).toThrow(
        expect.objectContaining({ name: 'TypeError' }),
      )
      const unexpected = new Error('could not get next value')
      const source = {
        [Symbol.iterator]() {
          return {
            next() {
              throw unexpected
            },
          }
        },
      }
      expect(() => concat(source).next()).toThrow(unexpected)
    })
  },
)

it.skipIf(skip)(
  'rejects reentrant fallback helpers and closes throwing iterators once',
  () => {
    const map = fallbackFor('Iterator.prototype.map')
    const source = [1, 2][Symbol.iterator]()
    let helper: Iterator<number>
    helper = Reflect.apply(map, source, [() => helper.next()])
    expect(() => helper.next()).toThrow(/recursive generator context/iu)
    expect(helper.next()).toEqual({ done: true, value: undefined })

    const closeError = new Error('cannot close the source')
    let attempts = 0
    const brokenSource = {
      next: () => ({ done: false, value: 1 }),
      return() {
        attempts++
        throw closeError
      },
    }
    const closing = Reflect.apply(map, brokenSource, [(value: number) => value])
    expect(closing.next()).toEqual({ done: false, value: 1 })
    expect(() => closing.return()).toThrow(closeError)
    expect(closing.return()).toEqual({ done: true, value: undefined })
    expect(attempts).toBe(1)
  },
)

it.skipIf(skip)(
  'rejects detached fallback helper methods on plain objects',
  () => {
    const map = fallbackFor('Iterator.prototype.map')
    const source = [1][Symbol.iterator]()
    const helper = Reflect.apply(map, source, [(value: number) => value + 1])

    for (const method of [helper.next, helper.return]) {
      expect(() => Reflect.apply(method, {}, [])).toThrow(
        /Object is not properly initialized/u,
      )
    }
    expect(helper.next()).toEqual({ done: false, value: 2 })
    expect(helper.return()).toEqual({ done: true, value: undefined })
  },
)

it.skipIf(skip)('rejects operations on an incomplete helper', () => {
  const { createIteratorFromClosure } = require(path.join(pkgPath, 'shared.js'))
  const helper = createIteratorFromClosure({})
  expect(() => helper.next()).toThrow('Generator context not set or invalid')
  expect(() => helper.return()).toThrow('Iterator must be an Object')
})

it.skipIf(skip)(
  'validates the receiver and normalizes completion for Iterator.from fallbacks',
  () => {
    const from = fallbackFor('Iterator.from')
    const wrap = from({ next: () => ({ done: false, value: 1 }) })
    expect(wrap.next()).toEqual({ done: false, value: 1 })
    expect(wrap.return()).toEqual({ done: true, value: undefined })
    const source = {
      next: () => ({ done: false, value: 1 }),
      return() {
        expect(this).toBe(source)
        return { done: true, value: 'from source' }
      },
    }
    expect(from(source).return()).toEqual({ done: true, value: 'from source' })
    for (const method of [wrap.next, wrap.return]) {
      expect(() => Reflect.apply(method, {}, [])).toThrow(/Iterated/u)
    }
    expect(() => from({ [Symbol.iterator]: false })).toThrow(
      /Method is not a function/u,
    )
  },
)

describe(
  'installing Iterator helpers on engines without native methods',
  { skip },
  () => {
    const names = [
      'drop',
      'every',
      'filter',
      'find',
      'flatMap',
      'forEach',
      'map',
      'reduce',
      'some',
      'take',
      'toArray',
    ]
    it.each(names)('installs and reuses Iterator.prototype.%s', name => {
      const prototype: object = Object.getPrototypeOf(
        Object.getPrototypeOf([][Symbol.iterator]()),
      )
      const shim: () => unknown = require(
        path.join(pkgPath, `Iterator.prototype.${name}`, 'shim.js'),
      )
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
      try {
        Reflect.deleteProperty(prototype, name)
        const installed = shim()
        expect(Object.getOwnPropertyDescriptor(prototype, name)).toEqual({
          configurable: true,
          enumerable: false,
          value: expect.any(Function),
          writable: true,
        })
        expect(Reflect.get(prototype, name)).toBe(installed)
        expect(shim()).toBe(installed)
      } finally {
        if (descriptor) {
          Object.defineProperty(prototype, name, descriptor)
        } else {
          Reflect.deleteProperty(prototype, name)
        }
      }
    })
  },
)

describe('iterator fallback invocation and cleanup', { skip }, () => {
  it('rejects construction through the public forEach wrapper', () => {
    const wrapper = require(path.join(pkgPath, 'Iterator.prototype.forEach'))
    expect(() => Reflect.construct(wrapper, [])).toThrow(TypeError)
  })

  it.each([
    'drop',
    'every',
    'filter',
    'find',
    'flatMap',
    'forEach',
    'map',
    'reduce',
    'some',
    'take',
    'toArray',
  ])('rejects constructing Iterator.prototype.%s', name => {
    const method = fallbackFor(`Iterator.prototype.${name}`)
    expect(() => Reflect.construct(method, [])).toThrow('not a constructor')
  })

  it.each(['every', 'filter', 'find', 'forEach', 'reduce', 'some'])(
    'closes the source if the %s callback throws',
    name => {
      const failure = new Error('callback failed')
      function* values() {
        yield 1
        yield 2
        yield 3
      }
      const iterator = values()
      const callback = () => {
        throw failure
      }
      const method = fallbackFor(`Iterator.prototype.${name}`)
      const invoke = () => Reflect.apply(method, iterator, [callback, 0])

      expect(name === 'filter' ? () => invoke().next() : invoke).toThrow(
        failure,
      )
      expect(iterator.next()).toMatchObject({ done: true })
    },
  )

  it('rejects direct construction of the abstract Iterator class', () => {
    const constructor = fallbackFor('Iterator')
    expect(() => constructor()).toThrow(
      'cannot be called or constructed directly',
    )
    expect(() => Reflect.construct(constructor, [])).toThrow(
      'cannot be called or constructed directly',
    )
    class CustomIterator extends constructor {}
    expect(new CustomIterator()).toBeInstanceOf(constructor)
  })

  it('rejects using Iterator.from as a constructor', () => {
    expect(() => Reflect.construct(fallbackFor('Iterator.from'), [])).toThrow(
      'not a constructor',
    )
  })

  it('returns done when a flat-mapped iterator without a return method is closed', () => {
    const source = { next: () => ({ done: false, value: 'one' }) }
    const iterator = Reflect.apply(
      fallbackFor('Iterator.prototype.flatMap'),
      source,
      [(value: string) => [value]],
    )
    expect(iterator.next()).toEqual({ done: false, value: 'one' })
    expect(iterator.return()).toEqual({ done: true, value: undefined })
    expect(iterator.next()).toEqual({ done: true, value: undefined })
  })

  it('rejects a bad zip mode before consuming an iterable', () => {
    const zip = fallbackFor('Iterator.zip')
    const iterator = [1, 2][Symbol.iterator]()
    expect(() => Reflect.construct(zip, [])).toThrow('not a constructor')
    expect(() => zip([iterator], { mode: 'unknown' })).toThrow('Invalid mode')
    expect(iterator.next()).toEqual({ value: 1, done: false })
  })
})

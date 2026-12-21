import { promisify } from 'node:util'

import { expect, it } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const cases: ReadonlyArray<readonly [object, readonly string[]]> = [
  [Array, ['array.from', 'array.of']],
  [
    Array.prototype,
    [
      'array-includes',
      'array.prototype.at',
      'array.prototype.every',
      'array.prototype.filter',
      'array.prototype.find',
      'array.prototype.findlast',
      'array.prototype.findlastindex',
      'array.prototype.flat',
      'array.prototype.flatmap',
      'array.prototype.foreach',
      'array.prototype.map',
      'array.prototype.reduce',
    ],
  ],
  [ArrayBuffer.prototype, ['arraybuffer.prototype.slice']],
  [Function.prototype, ['function.prototype.name']],
  [globalThis, ['es-aggregate-error', 'globalthis', 'is-nan']],
  [
    Object,
    [
      'object-is',
      'object.assign',
      'object.entries',
      'object.fromentries',
      'object.getownpropertydescriptors',
      'object.getprototypeof',
      'object.hasown',
      'object.values',
    ],
  ],
  [Object.getPrototypeOf(Uint8Array.prototype), ['typedarray.prototype.slice']],
  [Promise, ['promise.allsettled', 'promise.any']],
  [promisify, ['util.promisify']],
  [Reflect, ['reflect.getprototypeof', 'reflect.ownkeys']],
  [String, ['string.fromcodepoint']],
  [
    String.prototype,
    [
      'string.prototype.at',
      'string.prototype.codepointat',
      'string.prototype.endswith',
      'string.prototype.includes',
      'string.prototype.matchall',
      'string.prototype.padend',
      'string.prototype.padstart',
      'string.prototype.repeat',
      'string.prototype.replaceall',
      'string.prototype.split',
      'string.prototype.startswith',
      'string.prototype.trim',
      'string.prototype.trimend',
      'string.prototype.trimleft',
      'string.prototype.trimright',
      'string.prototype.trimstart',
    ],
  ],
]

it.each(
  cases.flatMap(([owner, packages]) => packages.map(name => ({ name, owner }))),
)(
  '$name returns its polyfill without changing native properties',
  ({ name, owner }) => {
    const { module: exported } = setupNpmPackageTest(import.meta.url, {
      package: name,
    })
    const keys = Reflect.ownKeys(owner)
    const before = keys.map(key => Object.getOwnPropertyDescriptor(owner, key))
    expect(exported.shim()).toBe(exported.getPolyfill())
    expect(Reflect.ownKeys(owner)).toEqual(keys)
    expect(
      keys.map(key => Object.getOwnPropertyDescriptor(owner, key)),
    ).toStrictEqual(before)
  },
)

it.each([
  ['array.prototype.toreversed', 'toReversed'],
  ['array.prototype.tosorted', 'toSorted'],
])(
  '%s installs a missing method and registers it as unscopable',
  (name, method) => {
    const { module: exported } = setupNpmPackageTest(import.meta.url, {
      package: name,
    })
    const prototype = Array.prototype
    const unscopables = prototype[Symbol.unscopables]
    const descriptor = Object.getOwnPropertyDescriptor(prototype, method)
    const priorUnscopable = Object.getOwnPropertyDescriptor(unscopables, method)
    try {
      expect(Reflect.deleteProperty(prototype, method)).toBe(true)
      expect(Reflect.deleteProperty(unscopables, method)).toBe(true)
      const implementation = exported.shim()
      expect(Reflect.get(prototype, method)).toBe(implementation)
      expect(Reflect.get(unscopables, method)).toBe(true)
      expect(exported.shim()).toBe(implementation)
    } finally {
      if (descriptor) {
        Object.defineProperty(prototype, method, descriptor)
      } else {
        Reflect.deleteProperty(prototype, method)
      }
      if (priorUnscopable) {
        Object.defineProperty(unscopables, method, priorUnscopable)
      } else {
        Reflect.deleteProperty(unscopables, method)
      }
    }
  },
)

it('object.groupby installs a missing method and returns it on subsequent calls', () => {
  const { module: exported } = setupNpmPackageTest(import.meta.url, {
    package: 'object.groupby',
  })
  const descriptor = Object.getOwnPropertyDescriptor(Object, 'groupBy')
  try {
    expect(Reflect.deleteProperty(Object, 'groupBy')).toBe(true)
    const implementation = exported.shim()
    expect(Object.getOwnPropertyDescriptor(Object, 'groupBy')).toEqual({
      configurable: true,
      enumerable: false,
      value: implementation,
      writable: true,
    })
    expect(exported.shim()).toBe(implementation)
    expect(implementation(['a', 'bb'], (text: string) => text.length)).toEqual({
      1: ['a'],
      2: ['bb'],
    })
  } finally {
    if (descriptor) {
      Object.defineProperty(Object, 'groupBy', descriptor)
    } else {
      Reflect.deleteProperty(Object, 'groupBy')
    }
  }
})

it('regexp.prototype.flags reinstalls a missing getter with native flag ordering', () => {
  const { module: exported } = setupNpmPackageTest(import.meta.url, {
    package: 'regexp.prototype.flags',
  })
  const prototype = RegExp.prototype
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'flags')
  try {
    expect(Reflect.deleteProperty(prototype, 'flags')).toBe(true)
    const getter = exported.shim()
    expect(Object.getOwnPropertyDescriptor(prototype, 'flags')).toMatchObject({
      configurable: true,
      enumerable: false,
      get: getter,
    })
    expect(/fixture/dgi.flags).toBe('dgi')
    expect(exported.shim()).toBe(getter)
  } finally {
    if (descriptor) {
      Object.defineProperty(prototype, 'flags', descriptor)
    } else {
      Reflect.deleteProperty(prototype, 'flags')
    }
  }
})

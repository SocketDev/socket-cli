/**
 * @file Test for object-keys package override. Tests ported from
 *   https://github.com/ljharb/object-keys/blob/ba2c1989270c7de969aa8498fc3b7c8e677806f3/test/shim.js.
 */

import { describe, expect, it } from 'vitest'

import { expectValidPackageStructure } from '../../../../../../utils/assertions.mts'
import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: objectKeys,
  pkgPath,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('should have valid package structure', () => {
    expectValidPackageStructure(pkgPath, objectKeys, 'function')
  })

  describe('basic functionality', () => {
    it('should work with an object literal', () => {
      const obj = {
        aNull: undefined,
        arr: [],
        bool: true,
        num: 42,
        obj: {},
        str: 'boz',
        undef: undefined,
      }
      const keys = objectKeys(obj)
      expect(Array.isArray(keys)).toBe(true)
      expect(keys).toEqual([
        'aNull',
        'arr',
        'bool',
        'num',
        'obj',
        'str',
        'undef',
      ])
    })

    it('should work with an array', () => {
      const arr = [1, 2, 3]
      const keys = objectKeys(arr)
      expect(Array.isArray(keys)).toBe(true)
      expect(keys).toEqual(['0', '1', '2'])
    })

    it('should work with an arguments object', () => {
      // eslint-disable-next-line unicorn/consistent-function-scoping
      function testArgs(_a: unknown, _b: unknown, _c: unknown) {
        const keys = objectKeys(arguments)
        expect(keys).toEqual(['0', '1', '2'])
      }
      testArgs(1, 2, 3)
    })

    it('should work with a boxed primitive', () => {
      expect(objectKeys(Object('hello'))).toEqual(['0', '1', '2', '3', '4'])

      expect(objectKeys(new String('hello'))).toEqual(['0', '1', '2', '3', '4'])

      const x = new String('x')
      ;(x as unknown as Record<string, unknown>)['y'] = 1
      expect(objectKeys(x).toSorted()).toEqual(['0', 'y'].toSorted())
    })

    it('should work with a function', () => {
      // eslint-disable-next-line unicorn/consistent-function-scoping
      const foo = () => {}
      ;(foo as unknown as Record<string, unknown>)['a'] = true

      expect(() => objectKeys(foo)).not.toThrow()
      expect(objectKeys(foo)).toEqual(['a'])
    })
  })

  describe('property filtering', () => {
    it('should return only own properties', () => {
      const obj = {
        a: 1,
        b: 2,
        c: 3,
      }
      const keys = objectKeys(obj)
      for (let i = 0, { length } = keys; i < length; i += 1) {
        const key = keys[i]
        expect(Object.hasOwn(obj, key)).toBe(true)
      }
    })

    it('should return only enumerable properties', () => {
      const obj = { __proto__: null, a: 1, b: 2, c: 3 }
      const loopedValues: string[] = []
      for (const k in obj) {
        if (Object.prototype.propertyIsEnumerable.call(obj, k)) {
          loopedValues.push(k)
        }
      }
      const keys = objectKeys(obj)
      for (let i = 0, { length } = keys; i < length; i += 1) {
        const key = keys[i]
        expect(loopedValues).toContain(key)
      }
    })

    it('should work with an object instance', () => {
      class Prototype {
        foo: boolean = true
      }
      const instance = new Prototype() as Prototype & Record<string, unknown>
      instance['bar'] = true
      const keys = objectKeys(instance)
      expect(Array.isArray(keys)).toBe(true)
      expect(keys.toSorted()).toEqual(['bar', 'foo'].toSorted())
    })
  })

  describe('shadowed properties', () => {
    it('should handle shadowed properties correctly', () => {
      const shadowedProps = [
        'constructor',
        'dummyControlProp',
        'hasOwnProperty',
        'isPrototypeOf',
        'propertyIsEnumerable',
        'toLocaleString',
        'toString',
        'valueOf',
      ]
      shadowedProps.sort()
      const shadowedObject: Record<string, unknown> = { __proto__: null }
      for (let i = 0; i < shadowedProps.length; i += 1) {
        shadowedObject[shadowedProps[i] as string] = i
      }
      const keys = objectKeys(shadowedObject)
      keys.sort()
      expect(keys).toEqual(shadowedProps)
    })
  })

  describe('edge cases', () => {
    it('should throw for non-objects', () => {
      expect(() => objectKeys(null)).toThrow(TypeError)
      expect(() => objectKeys(undefined)).toThrow(TypeError)
    })

    it('should work in iOS 5 mobile Safari scenario', () => {
      // eslint-disable-next-line unicorn/consistent-function-scoping
      const Foo = (() => {}) as unknown as Record<string, unknown>
      Foo['a'] = () => {}
      expect(objectKeys(Foo)).toEqual(['a'])
    })

    it('should work in environments with the dontEnum bug', () => {
      // eslint-disable-next-line unicorn/consistent-function-scoping
      function Foo() {}
      Foo.prototype.a = () => {}
      expect(objectKeys(Foo.prototype)).toContain('a')
    })
  })

  describe('shim functionality', () => {
    it('restores the captured Object.keys implementation after a replacement', () => {
      const original = Object.keys
      try {
        Object.keys = () => ['replacement']
        expect(objectKeys.shim()).toBe(original)
        expect(Object.keys({ present: 1 })).toEqual(['present'])
        expect(objectKeys.shim()).toBe(original)
      } finally {
        Object.keys = original
      }
    })
  })
})

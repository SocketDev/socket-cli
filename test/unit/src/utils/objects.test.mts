import { describe, expect, it } from 'vitest'

import {
  createEnum,
  getOwn,
  hasKeys,
  hasOwn,
  isObject,
  isRecord,
  pick,
  toSortedObject,
} from '../../../../src/utils/objects.mts'

describe('object helpers', () => {
  it('reads own properties without exposing inherited values', () => {
    const prototype = { inherited: 'parent' }
    const value = Object.assign(Object.create(prototype), { own: 'child' })

    expect(getOwn(value, 'own')).toBe('child')
    expect(getOwn(value, 'inherited')).toBeUndefined()
    expect(getOwn(null, 'own')).toBeUndefined()
    expect(getOwn(undefined, 'own')).toBeUndefined()
    expect(hasOwn(value, 'own')).toBe(true)
    expect(hasOwn(value, 'inherited')).toBe(false)
    expect(hasOwn(null, 'own')).toBe(false)
  })

  it('detects own enumerable keys and treats empty or nullish values as empty', () => {
    const inherited = Object.create({ parent: true })
    expect(hasKeys(inherited)).toBe(false)
    expect(hasKeys({ own: true })).toBe(true)
    expect(hasKeys({})).toBe(false)
    expect(hasKeys(null)).toBe(false)
    expect(hasKeys(undefined)).toBe(false)
  })

  it('distinguishes records from arrays and primitive values', () => {
    expect(isObject({})).toBe(true)
    expect(isObject([])).toBe(true)
    expect(isObject(null)).toBe(false)
    expect(isRecord({})).toBe(true)
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
    expect(isRecord('value')).toBe(false)
  })

  it('sorts string and symbol keys deterministically while preserving values', () => {
    const symbolB = Symbol('b')
    const symbolA = Symbol('a')
    const sorted = toSortedObject({ z: 1, a: 2, [symbolB]: 3, [symbolA]: 4 })

    expect(Reflect.ownKeys(sorted)).toEqual(['a', 'z', symbolA, symbolB])
    expect(sorted['a']).toBe(2)
    expect(sorted[symbolB]).toBe(3)
  })

  it('creates a frozen enum without inheriting object prototype keys', () => {
    const values = createEnum({ Ready: 'ready', Done: 'done' })

    expect(values).toEqual({ Ready: 'ready', Done: 'done' })
    expect(Object.isFrozen(values)).toBe(true)
    expect(Object.getPrototypeOf(values)).toBeNull()
  })

  it('picks only the requested properties', () => {
    expect(
      pick({ id: 3, name: 'Socket', active: true }, ['id', 'name']),
    ).toEqual({
      id: 3,
      name: 'Socket',
    })
  })
})

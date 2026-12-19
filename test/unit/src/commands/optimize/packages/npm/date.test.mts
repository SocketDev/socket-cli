/**
 * @file Tests for @socketregistry/date npm package override.
 */
import { describe, expect, it } from 'vitest'
import process from 'node:process'

import { requireOverride } from '../../../../../../utils/npm-package.mts'

const DateImpl = requireOverride('./date/Date')
const dateAuto = requireOverride('./date/auto')
const dateShim = requireOverride('./date/shim')

describe('date', () => {
  describe('Date constructor', () => {
    it('should export native Date', () => {
      expect(DateImpl).toBe(Date)
    })

    it('should create a Date instance', () => {
      const date = new DateImpl(2025, 9, 3)
      expect(date).toBeInstanceOf(Date)
    })

    it('should support Date.now()', () => {
      const now = DateImpl.now()
      expect(typeof now).toBe('number')
      expect(now).toBeGreaterThan(0)
    })

    it('should support Date.parse()', () => {
      const parsed = DateImpl.parse('2025-10-03T00:00:00.000Z')
      expect(typeof parsed).toBe('number')
      expect(parsed).toBeGreaterThan(0)
    })

    it('should support Date.UTC()', () => {
      const utc = DateImpl.UTC(2025, 9, 3)
      expect(typeof utc).toBe('number')
      expect(utc).toBeGreaterThan(0)
    })
  })

  describe('Date.prototype methods', () => {
    const testDate = new DateImpl('2025-10-03T12:34:56.789Z')

    it('should support getDate()', () => {
      const result = testDate.getDate()
      expect(typeof result).toBe('number')
    })

    it('should support getFullYear()', () => {
      const result = testDate.getFullYear()
      expect(typeof result).toBe('number')
      expect(result).toBe(2025)
    })

    it('should support getMonth()', () => {
      const result = testDate.getMonth()
      expect(typeof result).toBe('number')
      expect(result).toBeGreaterThanOrEqual(0)
      expect(result).toBeLessThanOrEqual(11)
    })

    it('should support getUTCDate()', () => {
      const result = testDate.getUTCDate()
      expect(typeof result).toBe('number')
      expect(result).toBe(3)
    })

    it('should support getUTCFullYear()', () => {
      const result = testDate.getUTCFullYear()
      expect(typeof result).toBe('number')
      expect(result).toBe(2025)
    })

    it('should support getUTCMonth()', () => {
      const result = testDate.getUTCMonth()
      expect(typeof result).toBe('number')
      expect(result).toBe(9)
    })

    it('should support toISOString()', () => {
      const result = testDate.toISOString()
      expect(typeof result).toBe('string')
      expect(result).toBe('2025-10-03T12:34:56.789Z')
    })

    it('should support toJSON()', () => {
      const result = testDate.toJSON()
      expect(typeof result).toBe('string')
      expect(result).toBe('2025-10-03T12:34:56.789Z')
    })

    it('should support toUTCString()', () => {
      const result = testDate.toUTCString()
      expect(typeof result).toBe('string')
      expect(result).toContain('2025')
    })
  })

  // Date string formatting is platform-dependent and may produce different
  // output on Windows due to timezone and locale differences.
  describe(
    'Date string formatting',
    { skip: process.platform === 'win32' },
    () => {
      const testDate = new DateImpl('2025-10-03T12:34:56.789Z')

      it('should support toDateString()', () => {
        const result = testDate.toDateString()
        expect(typeof result).toBe('string')
        expect(result).toContain('2025')
      })

      it('should support toString()', () => {
        const result = testDate.toString()
        expect(typeof result).toBe('string')
        expect(result).toContain('2025')
      })
    },
  )

  describe('shim', () => {
    it('should be a function', () => {
      expect(typeof dateShim).toBe('function')
    })

    it('should not throw when called', () => {
      expect(() => dateShim()).not.toThrow()
    })
  })

  describe('auto', () => {
    it('should not throw when required', () => {
      expect(dateAuto).toBeDefined()
    })
  })
})

describe('Date.parse month boundaries', () => {
  const parse = requireOverride('./date/Date.parse')

  it.each([
    ['2024-02-29T00:00:00.000Z', Date.UTC(2024, 1, 29)],
    ['2024-11-30', Date.UTC(2024, 10, 30)],
    ['+002000-02-29', Date.UTC(2000, 1, 29)],
    ['2024-02', Date.UTC(2024, 1, 1)],
    ['Thu, 29 Feb 2024 00:00:00 GMT', Date.UTC(2024, 1, 29)],
  ])('accepts %s', (date, milliseconds) => {
    expect(parse(date)).toBe(milliseconds)
  })

  it.each(['2024-11-31', '2024-02-30', '2023-02-29', '+001900-02-29'])(
    'rejects %s without rolling into the following month',
    date => {
      expect(parse(date)).toBeNaN()
    },
  )
})

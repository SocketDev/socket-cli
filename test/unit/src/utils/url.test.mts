import { describe, expect, it } from 'vitest'

import { isUrl, parseUrl } from '../../../../src/utils/url.mts'

describe('URL input validation', () => {
  it('parses URL strings and URL objects while rejecting invalid input', () => {
    expect(parseUrl('https://socket.dev/path')?.hostname).toBe('socket.dev')
    expect(parseUrl('not a URL')).toBeNull()
    expect(isUrl('https://socket.dev')).toBe(true)
    expect(isUrl(new URL('https://socket.dev'))).toBe(true)
    expect(isUrl('')).toBe(false)
    expect(isUrl(null)).toBe(false)
    expect(isUrl(42)).toBe(false)
  })
})

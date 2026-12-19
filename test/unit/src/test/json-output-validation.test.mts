import { expect, it } from 'vitest'

import {
  isSocketJsonError,
  isSocketJsonSuccess,
  validateSocketJson,
} from '../../../../src/test/json-output-validation.mts'

it('accepts CLI JSON with a matching exit status', () => {
  const success = validateSocketJson('{"ok":true,"data":0}', 0)
  expect(isSocketJsonSuccess(success)).toBe(true)
  expect(isSocketJsonError(success)).toBe(false)
  expect(success).toEqual({ ok: true, data: 0 })

  const failure = validateSocketJson(
    '{"ok":false,"message":"Missing input","code":2}',
    2,
  )
  expect(isSocketJsonSuccess(failure)).toBe(false)
  expect(isSocketJsonError(failure)).toBe(true)
  expect(failure).toEqual({ ok: false, message: 'Missing input', code: 2 })
})

it.each([
  ['not JSON', 0, 'Invalid JSON output'],
  ['{"ok":"yes"}', 0, "required 'ok' boolean"],
  ['{"ok":false,"message":"Missing input"}', 0, 'should be true'],
  ['{"ok":true,"data":null}', 0, "required 'data'"],
  ['{"ok":true,"data":[]}', 1, 'should be false'],
  ['{"ok":false,"message":""}', 1, "required 'message'"],
  ['{"ok":false,"message":"Missing input","code":"2"}', 2, 'must be a number'],
])('rejects %s with exit status %i', (output, code, message) => {
  expect(() => validateSocketJson(output, code)).toThrow(message)
})

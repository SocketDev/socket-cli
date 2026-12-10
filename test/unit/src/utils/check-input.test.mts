import { expect, it, vi } from 'vitest'

import { checkCommandInput } from '../../../../src/utils/check-input.mts'
import { logger } from '../../../../src/utils/logger.mts'

it('reports failed input as JSON with multiline guidance and skips silent successes', () => {
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  const previous = process.exitCode
  try {
    expect(
      checkCommandInput(
        'json',
        { test: true, nook: true, message: 'hidden', fail: '' },
        {
          test: false,
          message: 'Missing file\nPass a file path',
          fail: 'required',
        },
      ),
    ).toBe(false)
    expect(process.exitCode).toBe(2)
    const result = JSON.parse(String(log.mock.calls[0]?.[0]))
    expect(result).toMatchObject({ ok: false, message: 'Input error' })
    expect(result.data).toContain(
      'Missing file (required)\n    Pass a file path',
    )
    expect(result.data).not.toContain('hidden')
  } finally {
    process.exitCode = previous
    log.mockRestore()
  }
})

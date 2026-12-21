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

it('accepts valid input without changing the exit code or logging an error', () => {
  const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
  const previous = process.exitCode
  try {
    expect(
      checkCommandInput('text', {
        test: true,
        message: 'Valid file',
        fail: '',
      }),
    ).toBe(true)
    expect(process.exitCode).toBe(previous)
    expect(fail).not.toHaveBeenCalled()
  } finally {
    process.exitCode = previous
    fail.mockRestore()
  }
})

it('prints failed requirements in text mode and sets the usage exit code', () => {
  const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
  const previous = process.exitCode
  try {
    expect(
      checkCommandInput('text', {
        test: false,
        message: 'Invalid file',
        fail: 'Pass a readable file',
      }),
    ).toBe(false)
    expect(process.exitCode).toBe(2)
    expect(fail).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Invalid file'),
    )
  } finally {
    process.exitCode = previous
    fail.mockRestore()
  }
})

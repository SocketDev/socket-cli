import { expect, it, vi } from 'vitest'

import { failCommand } from '../../../../src/utils/fail-command.mts'
import { logger } from '../../../../src/utils/logger.mts'

it('sets the failure status before printing the message', () => {
  const original = process.exitCode
  const fail = vi.spyOn(logger, 'fail').mockImplementation(() => {
    expect(process.exitCode).toBe(1)
    return logger
  })
  try {
    process.exitCode = 0
    failCommand('Could not save changes.')
    expect(fail).toHaveBeenCalledExactlyOnceWith('Could not save changes.')
  } finally {
    process.exitCode = original
    fail.mockRestore()
  }
})

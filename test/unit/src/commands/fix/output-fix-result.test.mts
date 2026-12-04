import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockFailMsgWithBadge, mockLogger, mockSerializeResultJson } =
  vi.hoisted(() => ({
    mockFailMsgWithBadge: vi.fn(() => 'formatted failure'),
    mockLogger: {
      fail: vi.fn(),
      log: vi.fn(),
      success: vi.fn(),
    },
    mockSerializeResultJson: vi.fn(() => '{"ok":true}'),
  }))

vi.mock('../../../../../src/utils/logger.mts', () => ({ logger: mockLogger }))
vi.mock('../../../../../src/utils/fail-msg-with-badge.mts', () => ({
  failMsgWithBadge: mockFailMsgWithBadge,
}))
vi.mock('../../../../../src/utils/serialize-result-json.mts', () => ({
  serializeResultJson: mockSerializeResultJson,
}))

import { outputFixResult } from '../../../../../src/commands/fix/output-fix-result.mts'

describe('outputFixResult', () => {
  afterEach(() => {
    vi.clearAllMocks()
    process.exitCode = 0
  })

  it('serializes successful results in JSON mode', async () => {
    await outputFixResult({ ok: true, data: {} }, 'json')

    expect(mockSerializeResultJson).toHaveBeenCalledWith({ ok: true, data: {} })
    expect(mockLogger.log).toHaveBeenCalledWith('{"ok":true}')
    expect(mockLogger.success).not.toHaveBeenCalled()
  })

  it('sets the failure exit code and reports a human readable failure', async () => {
    await outputFixResult(
      { ok: false, message: 'Could not fix', cause: 'No patch', code: 7 },
      'text',
    )

    expect(process.exitCode).toBe(7)
    expect(mockFailMsgWithBadge).toHaveBeenCalledWith(
      'Could not fix',
      'No patch',
    )
    expect(mockLogger.fail).toHaveBeenCalledWith('formatted failure')
  })

  it('uses the default failure exit code and serializes failures in JSON mode', async () => {
    const result = { ok: false as const, message: 'Failed' }
    await outputFixResult(result, 'json')

    expect(process.exitCode).toBe(1)
    expect(mockSerializeResultJson).toHaveBeenCalledWith(result)
    expect(mockLogger.log).toHaveBeenCalledWith('{"ok":true}')
  })

  it('prints the completion message for successful human output', async () => {
    await outputFixResult({ ok: true, data: {} }, 'text')

    expect(mockLogger.log).toHaveBeenCalledWith('')
    expect(mockLogger.success).toHaveBeenCalledWith('Finished!')
  })
})

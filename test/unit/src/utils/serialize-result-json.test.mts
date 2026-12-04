import { afterEach, describe, expect, it, vi } from 'vitest'

import { debugDir, debugFn } from '../../../../src/utils/debug.mts'
import { logger } from '../../../../src/utils/logger.mts'
import { serializeResultJson } from '../../../../src/utils/serialize-result-json.mts'

vi.mock('../../../../src/utils/debug.mts', () => ({
  debugDir: vi.fn(),
  debugFn: vi.fn(),
}))
vi.mock('../../../../src/utils/logger.mts', () => ({
  logger: { fail: vi.fn() },
}))
vi.mock('../../../../src/utils/objects.mts', () => ({
  isObject: (value: unknown) => value !== null && typeof value === 'object',
}))

describe('serializing JSON command results', () => {
  const initialExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = initialExitCode
    vi.clearAllMocks()
  })

  it('prints object results as formatted JSON with a trailing newline', () => {
    expect(serializeResultJson({ ok: true, data: { count: 2 } })).toBe(
      '{\n  "ok": true,\n  "data": {\n    "count": 2\n  }\n}\n',
    )
    expect(process.exitCode).toBe(initialExitCode)
  })

  it.each([null, false, 7, 'text'])(
    'returns a structured failure for non-object input: %s',
    value => {
      const result = JSON.parse(serializeResultJson(value as any)) as Record<
        string,
        unknown
      >

      expect(result).toMatchObject({
        ok: false,
        message: 'Unable to serialize JSON',
        cause: expect.stringContaining('JSON was not an object'),
      })
      expect(process.exitCode).toBe(1)
      expect(debugFn).toHaveBeenCalledWith('inspect', { data: value })
    },
  )

  it('returns a structured failure and reports circular serialization errors', () => {
    const data: Record<string, unknown> = {}
    data.self = data

    const result = JSON.parse(serializeResultJson(data)) as Record<
      string,
      unknown
    >

    expect(result).toMatchObject({
      ok: false,
      message: 'Unable to serialize JSON',
      cause: expect.stringContaining('converting the data set to JSON'),
    })
    expect(process.exitCode).toBe(1)
    expect(logger.fail).toHaveBeenCalledOnce()
    expect(debugFn).toHaveBeenCalledWith('error', 'JSON serialization failed')
    expect(debugDir).toHaveBeenCalledWith('error', expect.any(TypeError))
  })
})

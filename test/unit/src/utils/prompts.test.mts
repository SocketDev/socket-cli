import confirmPrompt from '@inquirer/confirm'
import inputPrompt from '@inquirer/input'
import passwordPrompt from '@inquirer/password'
import selectPrompt from '@inquirer/select'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  Separator,
  confirm,
  input,
  password,
  select,
} from '../../../../src/utils/prompts.mts'
import spinner from '../../../../src/utils/spinner.mts'

vi.mock('@inquirer/confirm', () => ({ default: vi.fn() }))
vi.mock('@inquirer/input', () => ({ default: vi.fn() }))
vi.mock('@inquirer/password', () => ({ default: vi.fn() }))
vi.mock('@inquirer/select', () => ({
  default: vi.fn(),
  Separator: class Separator {},
}))
vi.mock('../../../../src/utils/spinner.mts', () => ({
  default: { isSpinning: false, start: vi.fn(), stop: vi.fn() },
}))

describe('interactive prompt wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(spinner.start).mockClear()
    vi.mocked(spinner.stop).mockClear()
    spinner.isSpinning = false
  })

  it('trims text answers and preserves non-string answers across prompt types', async () => {
    vi.mocked(inputPrompt).mockResolvedValue('  answer  ' as never)
    vi.mocked(confirmPrompt).mockResolvedValue(true as never)
    vi.mocked(passwordPrompt).mockResolvedValue(' secret ' as never)
    vi.mocked(selectPrompt).mockResolvedValue('selected' as never)

    await expect(input({ message: 'Name' })).resolves.toBe('answer')
    await expect(confirm({ message: 'Continue?' })).resolves.toBe(true)
    await expect(password({ message: 'Password' })).resolves.toBe('secret')
    await expect(select({ message: 'Choice', choices: [] })).resolves.toBe(
      'selected',
    )
    expect(Separator).toBeDefined()
  })

  it('passes an abort signal and restores a spinner after successful prompts', async () => {
    const activeSpinner = {
      isSpinning: true,
      start: vi.fn(),
      stop: vi.fn(),
    }
    vi.mocked(inputPrompt).mockResolvedValue('value' as never)

    await input({ message: 'Name' }, { spinner: activeSpinner as any })

    expect(activeSpinner.stop).toHaveBeenCalledOnce()
    expect(activeSpinner.start).toHaveBeenCalledOnce()
    expect(vi.mocked(inputPrompt).mock.calls[0]?.[1]).toMatchObject({
      signal: expect.any(AbortSignal),
    })
  })

  it('swallows non-TypeError prompt failures and restores the spinner', async () => {
    const activeSpinner = {
      isSpinning: true,
      start: vi.fn(),
      stop: vi.fn(),
    }
    vi.mocked(confirmPrompt).mockRejectedValue(new Error('cancelled'))

    await expect(
      confirm({ message: 'Continue?' }, { spinner: activeSpinner as any }),
    ).resolves.toBeUndefined()
    expect(activeSpinner.stop).toHaveBeenCalledOnce()
    expect(activeSpinner.start).toHaveBeenCalledOnce()
  })

  it('rethrows TypeErrors raised by a prompt', async () => {
    vi.mocked(inputPrompt).mockRejectedValue(new TypeError('bad prompt config'))

    await expect(input({ message: 'Name' })).rejects.toThrow(
      'bad prompt config',
    )
  })
})

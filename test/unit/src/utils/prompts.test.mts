import confirmPrompt from '@inquirer/confirm'
import inputPrompt from '@inquirer/input'
import passwordPrompt from '@inquirer/password'
import selectPrompt from '@inquirer/select'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isSea } from '../../../../src/sea/runtime.mts'
import {
  Separator,
  confirm,
  input,
  password,
  select,
} from '../../../../src/utils/prompts.mts'
import spinner from '../../../../src/utils/spinner.mts'
import { configureInteraction } from '../../../../src/utils/terminal/session.mts'

const nativePrompt = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/sea/runtime.mts', () => ({
  isSea: vi.fn(() => false),
}))
vi.mock('../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: (
    use: (ui: { showNativePrompt: typeof nativePrompt }) => unknown,
  ) => use({ showNativePrompt: nativePrompt }),
}))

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

  it('skips every prompt and never accepts a yes default with -n', async () => {
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    configureInteraction({ noInteractive: true })
    try {
      await expect(
        confirm({ message: 'Write?', default: true }),
      ).resolves.toBeUndefined()
      await expect(input({ message: 'Name' })).resolves.toBeUndefined()
      await expect(password({ message: 'Token' })).resolves.toBeUndefined()
      await expect(
        select({ message: 'Pick', choices: [] }),
      ).resolves.toBeUndefined()
      for (const prompt of [
        confirmPrompt,
        inputPrompt,
        passwordPrompt,
        selectPrompt,
        nativePrompt,
      ]) {
        expect(prompt).not.toHaveBeenCalled()
      }
    } finally {
      vi.unstubAllEnvs()
      configureInteraction({})
    }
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

function validate(value: string) {
  return value.length > 0
}

describe('SEA prompt routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    vi.mocked(isSea).mockReturnValue(true)
    for (const stream of ['stdin', 'stdout'] as const) {
      vi.spyOn(process, stream, 'get').mockReturnValue(
        Object.create(process[stream], { isTTY: { value: true } }),
      )
    }
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.mocked(isSea).mockReturnValue(false)
  })

  it('uses Inquirer for the npm build even when hosted inside a SEA', async () => {
    vi.stubEnv('SOCKET_SEA_BUILD', undefined)
    vi.mocked(confirmPrompt).mockResolvedValueOnce(true as never)
    await expect(confirm({ message: 'Continue?' })).resolves.toBe(true)
    expect(nativePrompt).not.toHaveBeenCalled()
  })

  it('selects the configured default and returns the selected choice value', async () => {
    const choices = [
      'first',
      { name: 'Second', value: 'second', description: 'Second choice' },
    ]
    nativePrompt.mockResolvedValueOnce(1)
    await expect(select({ choices, default: 'second' })).resolves.toBe('second')
    expect(nativePrompt).toHaveBeenCalledWith(
      {
        kind: 'select',
        message: '',
        options: [
          { name: 'first', description: '', value: 'first' },
          choices[1],
        ],
        selectedIndex: 1,
      },
      expect.any(AbortSignal),
    )
  })

  it('uses the selected card value when the npm list includes Cancel', async () => {
    nativePrompt.mockResolvedValueOnce(1)
    await expect(
      select({
        choices: [{ name: 'Cancel', value: '' }, 'create', 'github'],
        default: 'github',
        startChoices: {
          title: 'Setup',
          question: 'Which scan?',
          action: 'Begin',
          choices: [
            { label: 'Scan here', value: 'create' },
            { label: 'Scan GitHub', value: 'github' },
          ],
        },
      }),
    ).resolves.toBe('github')
    expect(nativePrompt).toHaveBeenCalledWith(
      expect.objectContaining({ selectedIndex: 1 }),
      expect.any(AbortSignal),
    )
  })

  it('returns false when the user selects No in a native confirmation', async () => {
    nativePrompt.mockResolvedValueOnce(1)
    await expect(
      confirm({ message: 'Continue?', default: false }),
    ).resolves.toBe(false)
    expect(nativePrompt).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Continue?', selectedIndex: 1 }),
      expect.any(AbortSignal),
    )
  })

  it('forwards input validation and returns the completed answer', async () => {
    nativePrompt.mockResolvedValueOnce('  example  ')
    await expect(
      input({ required: true, default: 'old', validate }),
    ).resolves.toBe('example')
    expect(nativePrompt).toHaveBeenCalledWith(
      {
        kind: 'input',
        message: '',
        required: true,
        defaultValue: 'old',
        validate,
      },
      expect.any(AbortSignal),
    )
  })

  it('preserves cancellation and surfaces a native initialization failure', async () => {
    nativePrompt
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('renderer unavailable'))
    await expect(
      password({ message: 'Token', required: true }),
    ).resolves.toBeUndefined()
    expect(nativePrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'password',
        message: 'Token',
        required: true,
      }),
      expect.any(AbortSignal),
    )
    await expect(password({ message: 'Token' })).rejects.toThrow(
      'renderer unavailable',
    )
  })

  it('routes choices with disabled entries or separators to Inquirer', async () => {
    vi.mocked(selectPrompt).mockResolvedValueOnce('enabled')
    const choices = [
      new Separator(),
      { value: 'disabled', disabled: true },
      'enabled',
    ]
    await expect(select({ choices })).resolves.toBe('enabled')
    expect(selectPrompt).toHaveBeenCalledWith(
      { choices },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(nativePrompt).not.toHaveBeenCalled()
  })

  it('keeps Inquirer prefilled input behavior in a native prompt', async () => {
    vi.mocked(inputPrompt).mockResolvedValueOnce('edited')
    await expect(input({ default: 'old', prefill: 'editable' })).resolves.toBe(
      'edited',
    )
    expect(inputPrompt).toHaveBeenCalledWith(
      { default: 'old', prefill: 'editable' },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })
})

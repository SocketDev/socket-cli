import confirmPrompt from '@inquirer/confirm'
import inputPrompt from '@inquirer/input'
import passwordPrompt from '@inquirer/password'
import selectPrompt, { Separator as InquirerSeparator } from '@inquirer/select'

import spinner from './spinner.mts'
import { isSeaBuild } from '../build-target.mts'
import { nonInteractive } from './terminal/session.mts'
import { withNativeUi } from '../sea/native-ui.mts'
import { isSea } from '../sea/runtime.mts'

import type { StartChoices } from './terminal/choices.mts'
import type { NativePrompt } from '../sea/opentui.mts'

type PromptContext = { signal?: AbortSignal; spinner?: typeof spinner }
type PromptSeparator = InstanceType<typeof InquirerSeparator>
type PromptOptions<Value = unknown> = {
  startChoices?: StartChoices<Value>
  message?: string
  validate?: (value: string) => string | boolean
  choices?: ReadonlyArray<string | Choice<Value> | PromptSeparator>
  [key: string]: unknown
}

export type Choice<Value> = {
  value: Value
  disabled?: boolean | string
  description?: string
  name?: string
  short?: string
  type?: never
}

const abortController = new AbortController()
export const promptSignal: AbortSignal = abortController.signal
for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => abortController.abort())
}
process.once('exit', () => abortController.abort())

type PromptImplementation<Result> = (
  config: never,
  context?: never,
) => Promise<Result>

type NativePromptAdapter<Result> = (
  config: PromptOptions,
) =>
  | { prompt: NativePrompt; result: (value: number | string) => Result }
  | undefined

function nativeSelect(config: PromptOptions, choices = config.choices) {
  if (
    !choices?.length ||
    choices.some(
      choice =>
        choice instanceof InquirerSeparator ||
        (typeof choice !== 'string' && choice.disabled),
    )
  ) {
    return undefined
  }
  const options = choices.map(choice => {
    if (typeof choice === 'string') {
      return { name: choice, description: '', value: choice }
    }
    const { description, name, value } = choice as Choice<unknown>
    return {
      name: name ?? String(value),
      description: description ?? '',
      value,
    }
  })
  const visible = config.startChoices?.choices ?? options
  if (!visible.length) {
    return undefined
  }
  return {
    prompt: {
      kind: 'select' as const,
      ...(config.startChoices && { startChoices: config.startChoices }),
      message: config.message ?? '',
      options,
      selectedIndex: Math.max(
        0,
        visible.findIndex(option => option.value === config['default']),
      ),
    },
    result: (index: number | string) => visible[Number(index)]?.value,
  }
}

function wrapPrompt<Result>(
  prompt: PromptImplementation<Result>,
  native?: NativePromptAdapter<Result>,
) {
  return async (
    config: PromptOptions,
    context?: PromptContext,
  ): Promise<Result | undefined> => {
    // Treat unattended prompts as canceled. Never infer consent from a default.
    if (nonInteractive) {
      return undefined
    }
    const { spinner: activeSpinner = spinner, ...contextWithoutSpinner } =
      context ?? {}
    const promptContext = {
      signal: promptSignal,
      ...contextWithoutSpinner,
    }
    const wasSpinning = !!activeSpinner?.isSpinning
    activeSpinner?.stop()
    let result: Result | undefined
    let usedNativeUi = false
    try {
      const view =
        isSeaBuild() &&
        native &&
        isSea() &&
        process.stdin.isTTY &&
        process.stdout.isTTY
          ? native(config)
          : undefined
      if (view) {
        usedNativeUi = true
        const value = await withNativeUi(ui =>
          ui.showNativePrompt(view.prompt, promptContext.signal),
        )
        result = value === undefined ? undefined : view.result(value)
      } else {
        result = await (
          prompt as unknown as (
            config: PromptOptions,
            context?: PromptContext,
          ) => Promise<Result>
        )(config, promptContext)
      }
    } catch (error) {
      if (error instanceof TypeError) {
        throw error
      }
      // Native initialization failures need to be visible, unlike a canceled prompt.
      if (usedNativeUi) {
        throw error
      }
    } finally {
      if (wasSpinning) {
        activeSpinner?.start()
      }
    }
    return typeof result === 'string' ? (result.trim() as Result) : result
  }
}

export const confirm = wrapPrompt(confirmPrompt, config =>
  nativeSelect({ ...config, default: config['default'] !== false }, [
    { name: 'Yes', value: true },
    { name: 'No', value: false },
  ]),
) as (
  config: PromptOptions<boolean>,
  context?: PromptContext,
) => Promise<boolean | undefined>
export const input = wrapPrompt(inputPrompt, config =>
  config['transformer'] || config['prefill']
    ? undefined
    : {
        prompt: {
          kind: 'input',
          validate: config.validate,
          message: config.message ?? '',
          defaultValue: String(config['default'] ?? ''),
          required: config['required'] === true,
        },
        result: String,
      },
) as (
  config: PromptOptions<string>,
  context?: PromptContext,
) => Promise<string | undefined>
export const password = wrapPrompt(passwordPrompt, config => ({
  prompt: {
    kind: 'password',
    message: config.message ?? '',
    defaultValue: '',
    required: config['required'] === true,
    validate: config.validate,
  },
  result: String,
})) as (
  config: PromptOptions<string>,
  context?: PromptContext,
) => Promise<string | undefined>
export const select = wrapPrompt(selectPrompt, nativeSelect) as <
  Value = string,
>(
  config: PromptOptions<Value>,
  context?: PromptContext,
) => Promise<Value | undefined>
export { InquirerSeparator as Separator }

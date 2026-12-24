import fs from 'node:fs'
import path from 'node:path'

import constants, { SOCKET_JSON } from '../../constants.mts'
import { extractName, extractOwner } from '../../utils/extract-names.mts'
import {
  detectDefaultBranch,
  getRepoInfo,
  gitBranch,
} from '../../utils/git.mts'
import { logger } from '../../utils/logger.mts'
import { input, select } from '../../utils/prompts.mts'
import {
  readSocketJsonSync,
  writeSocketJson,
} from '../../utils/socket-json.mts'
import {
  scanDefaults,
  setupAction,
  setupAnswer,
  setupCommand,
  setupFields,
  setupIntro,
  setupStep,
  setupTitle,
} from '../../utils/terminal/scan-setup.mts'

import type { CResult } from '../../types.mts'
import type {
  SetupAnswers,
  SetupCommand,
  SetupConfig,
  SetupField,
} from '../../utils/terminal/scan-setup.mts'

export async function setupScanConfig(
  cwd: string,
  defaultOnReadError = false,
): Promise<CResult<unknown>> {
  const jsonPath = path.join(cwd, SOCKET_JSON)
  if (fs.existsSync(jsonPath)) {
    logger.info(`Found ${SOCKET_JSON} at ${jsonPath}`)
  } else {
    logger.info(`No ${SOCKET_JSON} found at ${cwd}, will generate a new one`)
  }

  logger.log('')
  for (const line of setupIntro) {
    logger.log(line)
  }
  logger.log('')

  const sockJsonCResult = readSocketJsonSync(cwd, defaultOnReadError)
  if (!sockJsonCResult.ok) {
    return sockJsonCResult
  }

  const sockJson = sockJsonCResult.data
  if (!sockJson.defaults) {
    sockJson.defaults = {}
  }
  if (!sockJson.defaults.scan) {
    sockJson.defaults.scan = {}
  }

  const target = await select<SetupCommand | ''>({
    message: setupCommand.npm,
    choices: setupCommand.choices.map(({ description, label, value }) => ({
      name: label,
      value,
      ...(value === '' && { description }),
    })),
    startChoices: {
      question: setupCommand.question,
      title: setupTitle,
      action: setupAction,
      choices: setupCommand.choices.filter(choice => choice.value),
    },
  })
  if (!target) {
    return canceledByUser()
  }

  const previous: SetupConfig = sockJson.defaults.scan[target] ?? {}
  const answers: SetupAnswers = {}
  // Both suggestions come from the same remote. Read it only if needed,
  // and keep the result (even a missing remote) local to this setup run.
  let origin: ReturnType<typeof getRepoInfo> | undefined
  const readOrigin = () => (origin ??= getRepoInfo(cwd))
  // The GitHub answer sets the rest of the route. Ask one question at a time
  // so cancellation does not trigger more Git lookups or change the file.
  let fields = setupFields(target, false)
  for (let i = 0; i < fields.length; i++) {
    const key = fields[i]!
    // eslint-disable-next-line no-await-in-loop -- Prompts must run in order.
    const value = await askSetupField(key, previous, cwd, readOrigin)
    if (value === undefined) {
      return canceledByUser()
    }
    answers[key] = value
    if (key === 'all' && value === 'yes') {
      fields = setupFields(target, true)
    }
  }

  const review = setupStep('review')
  if (
    !(await select({
      message: review.npm.replace('{path}', () => jsonPath),
      choices: review.choices!.map(({ description, label }) => ({
        name: label,
        value: label === 'yes',
        description,
      })),
    }))
  ) {
    return canceledByUser()
  }
  sockJson.defaults.scan[target] = scanDefaults(
    target,
    answers,
    constants.ENV.GITHUB_API_URL,
    previous,
  )
  return await writeSocketJson(cwd, sockJson)
}

export async function askSetupField(
  key: SetupField,
  config: SetupConfig,
  cwd: string,
  readOrigin: () => ReturnType<typeof getRepoInfo>,
) {
  const { choices, npm: message } = setupStep(key)
  const saved = setupAnswer(config[key])
  if (choices) {
    return await select<string>({
      message,
      choices: choices.map(({ description, label, value }) => ({
        name: label,
        value: value ?? label,
        description,
      })),
      default: saved,
    })
  }
  let initial: string | undefined = saved
  if (!initial) {
    if (key === 'repo') {
      initial = extractName((await readOrigin())?.repo ?? '')
    } else if (key === 'branch') {
      initial = (await gitBranch(cwd)) || (await detectDefaultBranch(cwd))
    } else if (key === 'workspace') {
      initial = extractOwner((await readOrigin())?.owner ?? '') ?? ''
    } else if (key === 'githubApiUrl') {
      initial = constants.ENV.GITHUB_API_URL
    } else if (key === 'repos') {
      initial = undefined
    }
  }
  return await input({ message, default: initial, required: false })
}

export function canceledByUser(): CResult<{ canceled: boolean }> {
  logger.log('')
  logger.info('User canceled')
  logger.log('')
  return { ok: true, data: { canceled: true } }
}

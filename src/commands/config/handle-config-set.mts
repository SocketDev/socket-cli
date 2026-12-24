import { outputConfigSet } from './output-config-set.mts'
import { removeReplacedKeychainToken } from '../login/apply-login.mts'
import { CONFIG_KEY_API_TOKEN, CONFIG_KEY_AUTH_TYPE } from '../../constants.mts'
import {
  getSavedTokenSource,
  replaceSavedTokenSource,
  updateConfigValue,
} from '../../utils/config.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'

import type { CResult, OutputKind } from '../../types.mts'
import type { LocalConfig } from '../../utils/config.mts'

export async function handleConfigSet({
  key,
  outputKind,
  value,
}: {
  key: keyof LocalConfig
  outputKind: OutputKind
  value: string
}) {
  debugFn('notice', `Setting config ${key}`)
  debugDir('inspect', { key, outputKind })

  const source =
    key === CONFIG_KEY_API_TOKEN ? getSavedTokenSource() : undefined
  if (source) {
    let result: CResult<undefined | string>
    try {
      replaceSavedTokenSource('api-token', { apiToken: value })
      result = {
        ok: true,
        message: "Config key 'apiToken' was updated",
        data: undefined,
      }
    } catch {
      result = {
        ok: false,
        code: 1,
        message: 'Could not save the API token. Your old login was kept.',
      }
    }
    if (result.ok) {
      await removeReplacedKeychainToken(source)
    }
    await outputConfigSet(result, outputKind)
    return
  }

  const result = updateConfigValue(key, value)
  if (result.ok && !result.data && key === CONFIG_KEY_API_TOKEN) {
    // An explicit API-token update must take precedence over a saved OAuth
    // session, which otherwise remains the active credential source.
    updateConfigValue(CONFIG_KEY_AUTH_TYPE, 'api-token')
  }

  // `config set` is a one-shot command: an in-memory-only change is a no-op
  // because the process exits before anything reads it. updateConfigValue only
  // populates `data` when the config is read-only (a full --config /
  // SOCKET_CLI_CONFIG / SOCKET_CLI_NO_API_TOKEN override), so in that case
  // report a failure instead of a misleading success.
  const outcome: CResult<undefined | string> =
    result.ok && result.data
      ? {
          ok: false,
          code: 1,
          message: `Config key '${key}' was not saved`,
          cause: result.data,
        }
      : result

  debugFn('notice', `Config update ${outcome.ok ? 'succeeded' : 'failed'}`)
  debugDir('inspect', { outcome, result })

  await outputConfigSet(outcome, outputKind)
}

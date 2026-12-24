import {
  CONFIG_KEY_API_BASE_URL,
  CONFIG_KEY_API_PROXY,
  CONFIG_KEY_API_TOKEN,
  CONFIG_KEY_AUTH_TYPE,
  CONFIG_KEY_ENFORCED_ORGS,
} from '../../constants.mts'
import { updateConfigValue } from '../../utils/config.mts'
import { logger } from '../../utils/logger.mts'
import { removeKeychainToken } from '../../utils/token-store.mts'

import type { TokenSource } from '../../utils/token-store.mts'

export function applyLogin(
  apiToken: string,
  enforcedOrgs: string[],
  apiBaseUrl: string | undefined,
  apiProxy: string | undefined,
) {
  updateConfigValue(CONFIG_KEY_ENFORCED_ORGS, enforcedOrgs)
  updateConfigValue(CONFIG_KEY_API_TOKEN, apiToken)
  updateConfigValue(CONFIG_KEY_AUTH_TYPE, 'api-token')
  updateConfigValue(CONFIG_KEY_API_BASE_URL, apiBaseUrl)
  updateConfigValue(CONFIG_KEY_API_PROXY, apiProxy)
}

export async function removeReplacedKeychainToken(
  source: TokenSource,
): Promise<void> {
  if (source.provider === 'keychain') {
    try {
      await removeKeychainToken(source.reference)
    } catch {
      logger.warn('Remove the old Socket CLI item in Keychain Access.')
    }
  }
}

import { randomUUID } from 'node:crypto'

import { chooseEnforcedOrgs } from './enforced-orgs.mts'
import constants, { CONFIG_KEY_ENFORCED_ORGS } from '../../constants.mts'
import { tokenFailureMessage } from '../../utils/api-token.mts'
import {
  getConfigValueOrUndef,
  getSavedTokenSource,
  isConfigFromFlag,
  saveTokenSource,
} from '../../utils/config.mts'
import { logger } from '../../utils/logger.mts'
import { logoutOAuth } from '../../utils/oauth.mts'
import { getOrgSlugs } from '../../utils/organization.mts'
import { password } from '../../utils/prompts.mts'
import {
  getDefaultApiBaseUrl,
  getDefaultProxyUrl,
  setupSdk,
} from '../../utils/sdk.mts'
import {
  normalizeToken,
  readStoredToken,
  readTokenInput,
  removeKeychainToken,
  resolveLoginTokenReference,
  saveKeychainToken,
  tokenApiOrigin,
} from '../../utils/token-store.mts'
import { fetchOrganization } from '../organization/fetch-organization-list.mts'

import type { TokenSource, VaultProvider } from '../../utils/token-store.mts'

type LoginOptions = {
  apiBaseUrl?: string | undefined
  apiProxy?: string | undefined
  interactive: boolean
} & ({ provider: 'keychain' } | { provider: VaultProvider; reference: string })

export async function attemptStoredLogin(options: LoginOptions): Promise<void> {
  const directory = constants.socketAppDataPath
  const previous = getSavedTokenSource()
  if (
    !directory ||
    isConfigFromFlag() ||
    constants.ENV.SOCKET_CLI_NO_API_TOKEN
  ) {
    throw new Error('Remove the config override before saving a Socket login.')
  }
  const { provider } = options
  if (provider === 'keychain' && process.platform !== 'darwin') {
    throw new Error(
      'Keychain login needs macOS. Use a vault or set SOCKET_CLI_API_TOKEN.',
    )
  }
  const apiBaseUrl =
    options.apiBaseUrl || getDefaultApiBaseUrl() || constants.API_V0_URL
  const apiProxy = options.apiProxy || getDefaultProxyUrl()
  const source: TokenSource = {
    apiOrigin: tokenApiOrigin(apiBaseUrl),
    provider,
    reference:
      provider === 'keychain'
        ? randomUUID()
        : await resolveLoginTokenReference(provider, options.reference),
  }

  let token: string
  if (provider !== 'keychain') {
    token = await readStoredToken(source)
  } else if (!process.stdin.isTTY) {
    token = await readTokenInput(process.stdin)
  } else {
    if (!options.interactive) {
      throw new Error('Pipe in a Socket API token or turn on terminal prompts.')
    }
    const value = await password({ message: 'Paste your Socket API token.' })
    if (value === undefined) {
      throw new Error('Socket login canceled.')
    }
    token = normalizeToken(value)
  }

  const sdk = await setupSdk({ apiBaseUrl, apiProxy, apiToken: token })
  const orgs =
    sdk.ok &&
    (await fetchOrganization({
      description: 'token verification',
      silence: true,
      sdk: sdk.data,
    }))
  if (!orgs || !orgs.ok) {
    throw new Error(
      tokenFailureMessage(
        sdk.ok ? undefined : sdk.cause,
        'Socket could not verify the token. Check it and try again.',
      ),
    )
  }
  const { organizations } = orgs.data
  const promptForEnforcement =
    options.interactive && (provider !== 'keychain' || process.stdin.isTTY)
  const previousIds = promptForEnforcement
    ? undefined
    : (getConfigValueOrUndef(CONFIG_KEY_ENFORCED_ORGS) ?? [])
  const enforcedOrgs = await chooseEnforcedOrgs(organizations, previousIds)
  if (enforcedOrgs === undefined) {
    throw new Error('Socket login canceled.')
  }
  if (provider === 'keychain') {
    await saveKeychainToken(source.reference, token)
  }
  try {
    saveTokenSource(source, {
      apiBaseUrl,
      apiProxy,
      defaultOrg: getOrgSlugs(organizations)[0],
      enforcedOrgs,
    })
  } catch {
    if (provider === 'keychain') {
      try {
        await removeKeychainToken(source.reference)
      } catch {
        logger.warn('Remove the new Socket CLI item in Keychain Access.')
      }
    }
    throw new Error('Could not save the Socket login. Your old login was kept.')
  }
  if (previous?.provider === 'keychain') {
    try {
      await removeKeychainToken(previous.reference)
    } catch {
      logger.warn('Remove the old Socket CLI item in Keychain Access.')
    }
  }
  try {
    const result = await logoutOAuth(directory, { apiProxy })
    if (result.warning) {
      logger.warn('The previous browser sign-in could not be removed.')
    }
  } catch {
    logger.warn('The previous browser sign-in could not be removed.')
  }
  logger.success('Socket API token verified and login saved.')
  if (constants.ENV.SOCKET_CLI_API_TOKEN) {
    logger.warn('This session still uses SOCKET_CLI_API_TOKEN.')
  }
}

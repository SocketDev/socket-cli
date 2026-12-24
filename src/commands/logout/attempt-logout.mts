import { applyLogout } from './apply-logout.mts'
import constants from '../../constants.mts'
import { getSavedTokenSource, isConfigFromFlag } from '../../utils/config.mts'
import { isErrnoException } from '../../utils/errno.mts'
import { errorMessage } from '../../utils/errors.mts'
import { failCommand } from '../../utils/fail-command.mts'
import { logger } from '../../utils/logger.mts'
import { logoutOAuth } from '../../utils/oauth.mts'
import { getDefaultProxyUrl } from '../../utils/sdk.mts'
import { removeKeychainToken } from '../../utils/token-store.mts'

export async function attemptLogout() {
  try {
    const source = getSavedTokenSource()
    if (isConfigFromFlag()) {
      throw new Error(
        'Remove the config override and run `socket logout` again.',
      )
    }
    const directory = constants.socketAppDataPath
    if (!directory) {
      throw new Error('Check your home folder and run `socket logout` again.')
    }
    const apiProxy = getDefaultProxyUrl()
    applyLogout()
    if (source?.provider === 'keychain') {
      try {
        await removeKeychainToken(source.reference)
      } catch {
        logger.warn('Remove the Socket CLI item in Keychain Access.')
      }
    }
    const result = await logoutOAuth(directory, { apiProxy })
    logger.success('Successfully logged out')
    if (result.warning) {
      logger.warn(`Local sign-out completed. ${result.warning}`)
    }
    if (constants.ENV.SOCKET_CLI_API_TOKEN) {
      logger.warn(
        'SOCKET_CLI_API_TOKEN remains active and takes precedence until it is unset.',
      )
    }
  } catch (error) {
    failCommand('Could not finish signing out.')
    logger.warn(
      isErrnoException(error) &&
        ['EACCES', 'EPERM', 'EROFS'].includes(error.code ?? '')
        ? 'Check your settings folder permissions and run `socket logout` again.'
        : errorMessage(error),
    )
  }
}

import updateNotifier from 'tiny-updater'

import { logger } from './logger.mts'
import { isSeaBuild } from '../build-target.mts'
import constants from '../constants.mts'
import { nativeUpdateNotice } from '../sea/update-notice.mts'

// Only the v1 npm build checks the stable npm dist-tag at startup.
export async function runSelfUpdateCheck(): Promise<void> {
  if (process.env['NO_UPDATE_NOTIFIER']) {
    return
  }

  const version = constants.ENV.INLINED_SOCKET_CLI_VERSION
  const force = process.env['SOCKET_CLI_FORCE_UPDATE_NOTIFIER'] === '1'
  if (isSeaBuild()) {
    if (process.stdout.isTTY && process.stderr.isTTY && !process.env['CI']) {
      const notice = await nativeUpdateNotice(
        version,
        constants.socketAppDataPath,
        force,
      )
      if (notice) {
        logger.error(notice)
      }
    }
    return
  }

  await updateNotifier({
    name: constants.SOCKET_CLI_BIN_NAME,
    registryUrl: 'https://registry.npmjs.org/',
    ttl: force ? 0 : 86_400_000 /* 24 hours in milliseconds */,
    version,
    logCallback: (_name: string, version: string, latest: string) => {
      logger.log(
        `Socket ${version} → ${latest}. Update with your favorite package manager.`,
      )
    },
  })
}

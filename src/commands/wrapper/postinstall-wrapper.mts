import fs from 'node:fs'

import { getBashrcDetails } from '../../utils/completion.mts'
import { debugDir, debugFn } from '../../utils/debug.mts'
import { logger } from '../../utils/logger.mts'
import { updateInstalledTabCompletionScript } from '../install/setup-tab-completion.mts'

export async function postinstallWrapper() {
  logger.log('To use Socket Firewall for npm and npx, run `socket sfw on`.')

  // Attempt to update the existing tab completion
  let updatedTabCompletion = false
  try {
    const details = getBashrcDetails('') // Note: command is not relevant, we just want the config path
    if (details.ok) {
      if (fs.existsSync(details.data.targetPath)) {
        // Replace the file with the one from this installation
        const result = updateInstalledTabCompletionScript(
          details.data.targetPath,
        )
        if (result.ok) {
          // This will work no matter what alias(es) were registered since that
          // is controlled by bashrc and they all share the same tab script.
          logger.success('Updated the installed Socket tab completion script')
          updatedTabCompletion = true
        }
      }
    }
  } catch (e) {
    debugFn('warn', 'Tab completion setup failed (non-fatal)')
    debugDir('warn', e)
    // Ignore. Skip tab completion setup.
  }
  if (!updatedTabCompletion) {
    // Setting up tab completion requires bashrc modification. I'm not sure if
    // it's cool to just do that from an npm install...
    logger.log('Run `socket install completion` to setup bash tab completion')
  }
}

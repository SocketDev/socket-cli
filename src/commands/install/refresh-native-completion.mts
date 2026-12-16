import fs from 'node:fs'

import { updateInstalledTabCompletionScript } from './setup-tab-completion.mts'
import constants from '../../constants.mts'
import {
  bashDropInPath,
  getBashrcDetails,
  installBashDropIn,
  isManagedBashDropIn,
  migrateBashrcLoaders,
  readBashrc,
} from '../../utils/completion.mts'

import type { NativeCompletionMode } from '../../paths/completion.mts'

export async function refreshNativeCompletion(
  mode: NativeCompletionMode,
  executable = process.execPath,
) {
  const result = getBashrcDetails('socket')
  if (!result.ok || !constants.homePath) {
    return
  }
  const completion = result.data
  const installed = fs.lstatSync(completion.targetPath, {
    throwIfNoEntry: false,
  })
  if (installed && !installed.isFile()) {
    return
  }
  const dropIn = bashDropInPath('socket')
  if (mode === 'refresh') {
    if (installed || (dropIn && isManagedBashDropIn(dropIn))) {
      updateInstalledTabCompletionScript(completion)
    }
    return
  }

  const bashrc = readBashrc()
  const original = bashrc.content ?? ''
  const profile =
    mode === 'upgrade'
      ? migrateBashrcLoaders(original, completion)
      : {
          content: original,
          found: original.includes(completion.toAddToBashrc),
        }
  if (profile.found) {
    updateInstalledTabCompletionScript(completion)
    if (profile.content !== original) {
      fs.writeFileSync(bashrc.file, profile.content, 'utf8')
    }
  } else if (
    (mode === 'upgrade' && installed) ||
    (dropIn && isManagedBashDropIn(dropIn))
  ) {
    updateInstalledTabCompletionScript(completion)
  } else if (
    mode === 'install' &&
    dropIn &&
    !fs.lstatSync(dropIn, { throwIfNoEntry: false })
  ) {
    updateInstalledTabCompletionScript(completion)
    await installBashDropIn(dropIn, completion, executable)
  }
}

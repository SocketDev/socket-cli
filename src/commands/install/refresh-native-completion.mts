import fs from 'node:fs'
import path from 'node:path'

import {
  setupTabCompletion,
  updateInstalledTabCompletionScript,
} from './setup-tab-completion.mts'
import constants from '../../constants.mts'
import {
  getBashrcDetails,
  isManagedNativeBashDropIn,
  nativeBashDropIn,
  nativeBashDropInMarker,
} from '../../utils/completion.mts'
import { writeAtomicallyWithoutOverwrite } from '../../utils/write-new-file.mts'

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
  const dropIn = nativeBashDropIn()
  const hasDropIn = !!dropIn && isManagedNativeBashDropIn(dropIn)
  if (mode === 'refresh') {
    if (hasDropIn || installed) {
      updateInstalledTabCompletionScript(completion)
    }
    return
  }

  const bashrc = path.join(constants.homePath, '.bashrc')
  const content = fs.statSync(bashrc, { throwIfNoEntry: false })?.isFile()
    ? fs.readFileSync(bashrc, 'utf8')
    : ''
  if (
    content.includes(completion.toAddToBashrc) ||
    (mode === 'upgrade' && content.includes(completion.legacyBashrcContent))
  ) {
    await setupTabCompletion('socket')
  } else if (hasDropIn || (mode === 'upgrade' && installed)) {
    updateInstalledTabCompletionScript(completion)
  } else if (
    mode === 'install' &&
    dropIn &&
    !fs.lstatSync(dropIn, { throwIfNoEntry: false })
  ) {
    updateInstalledTabCompletionScript(completion)
    const quotedExecutable = executable.replace(/["$`\\]/g, '\\$&')
    const loader = `${nativeBashDropInMarker}if [[ "$(type -P socket)" -ef "${quotedExecutable}" ]]; then
    ${completion.sourcingCommand}
    ${completion.completionCommand}
fi
`
    await writeAtomicallyWithoutOverwrite(dropIn, async temporary => {
      await fs.promises.writeFile(temporary, loader, { mode: 0o644 })
    })
  }
}

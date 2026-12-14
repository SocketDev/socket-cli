import fs from 'node:fs'
import path from 'node:path'

import { isSeaBuild } from '../build-target.mts'
import constants from '../constants.mts'
import { completionNames } from '../paths/completion.mts'

import type { CResult } from '../types.mts'

export function getBashrcDetails(targetCommandName: string): CResult<{
  completionCommand: string
  legacyBashrcContent: string
  sourcePath: string
  sourcingCommand: string
  toAddToBashrc: string
  targetName: string
  targetPath: string
}> {
  // The target is written to .bashrc. Accept names and paths, never shell code.
  if (
    targetCommandName &&
    !/^[a-zA-Z0-9_./][a-zA-Z0-9_./+-]*$/.test(targetCommandName)
  ) {
    return {
      ok: false,
      message: 'Use a command name or path like socket or ./sd.',
    }
  }
  const sourcePath = path.join(constants.distPath, 'socket-completion.bash')
  if (!fs.existsSync(sourcePath)) {
    return {
      ok: false,
      message: 'Tab Completion script not found',
      cause: `Expected to find completion script at \`${sourcePath}\` but it was not there`,
    }
  }

  const { socketAppDataPath } = constants
  if (!socketAppDataPath) {
    return {
      ok: false,
      message: 'Could not determine config directory',
      cause: 'Failed to get config path',
    }
  }

  const { file, provider } = completionNames(isSeaBuild())
  // Bash 3.2 needs filename handling at registration time. Optique toggles
  // it per suggestion when the shell has compopt.
  const completionCommand = `complete -o filenames -F _${provider} ${targetCommandName}`

  // Location of completion script in config after installing
  const completionScriptPath = path.join(
    path.dirname(socketAppDataPath),
    'completion',
    file,
  )

  const quotedPath = completionScriptPath.replace(/["$`\\]/g, '\\$&')
  const bashrcContent = `# Socket CLI completion for "${targetCommandName}"
if [ -f "${quotedPath}" ]; then
    # Load the tab completion script
    source "${quotedPath}"
    # Tell bash to use this function for tab completion of this function
    ${completionCommand}
fi
`

  return {
    ok: true,
    data: {
      sourcePath,
      sourcingCommand: `source "${quotedPath}"`,
      completionCommand,
      toAddToBashrc: bashrcContent,
      // Match the entire old loader so upgrades leave user edits untouched.
      legacyBashrcContent: bashrcContent.replace(
        '\n    complete -o filenames -F ',
        '\n    complete -F ',
      ),
      targetName: targetCommandName,
      targetPath: completionScriptPath,
    },
  }
}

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

  const completionDir = path.join(path.dirname(socketAppDataPath), 'completion')
  const completionScriptPath = path.join(completionDir, file)
  const quotedPath = completionScriptPath.replace(/["$`\\]/g, '\\$&')
  const legacy = completionNames(false)

  return {
    ok: true,
    data: {
      sourcePath,
      sourcingCommand: `source "${quotedPath}"`,
      completionCommand,
      toAddToBashrc: bashrcLoader(
        targetCommandName,
        quotedPath,
        completionCommand,
      ),
      // Old npm and native builds shared the same script and Bash function.
      legacyBashrcContent: bashrcLoader(
        targetCommandName,
        path.join(completionDir, legacy.file),
        `complete -F _${legacy.provider} ${targetCommandName}`,
      ),
      targetName: targetCommandName,
      targetPath: completionScriptPath,
    },
  }
}

function bashrcLoader(
  targetCommandName: string,
  scriptPath: string,
  completionCommand: string,
) {
  return `# Socket CLI completion for "${targetCommandName}"
if [ -f "${scriptPath}" ]; then
    # Load the tab completion script
    source "${scriptPath}"
    # Tell bash to use this function for tab completion of this function
    ${completionCommand}
fi
`
}

export const nativeBashDropInMarker = '# Socket CLI native Bash completion\n'

export function nativeBashDropIn() {
  const { homePath } = constants
  if (!homePath) {
    return undefined
  }
  const dataHome = process.env['XDG_DATA_HOME']
  const userDir = process.env['BASH_COMPLETION_USER_DIR']?.split(':')[0]
  const completionDir =
    userDir ||
    path.join(
      dataHome && path.isAbsolute(dataHome)
        ? dataHome
        : path.join(homePath, '.local', 'share'),
      'bash-completion',
    )
  return path.isAbsolute(completionDir)
    ? path.join(completionDir, 'completions', 'socket')
    : undefined
}

export function isManagedNativeBashDropIn(file: string): boolean {
  return (
    fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === true &&
    fs.readFileSync(file, 'utf8').startsWith(nativeBashDropInMarker)
  )
}

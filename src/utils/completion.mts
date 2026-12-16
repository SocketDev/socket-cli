import fs from 'node:fs'
import path from 'node:path'

import { isSeaBuild } from '../build-target.mts'
import constants from '../constants.mts'
import { isErrnoException } from './errors.mts'
import { writeAtomicallyWithoutOverwrite } from './write-new-file.mts'
import { completionNames } from '../paths/completion.mts'

import type { CResult } from '../types.mts'

interface BashrcDetails {
  completionCommand: string
  legacyBashrcLoaders: string[]
  sourcePath: string
  sourcingCommand: string
  toAddToBashrc: string
  targetPath: string
}

export function getBashrcDetails(
  targetCommandName: string,
  requireSource = true,
): CResult<BashrcDetails> {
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
  if (requireSource && !fs.existsSync(sourcePath)) {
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

  const native = isSeaBuild()
  const { file, provider } = completionNames(native)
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
      sourcingCommand: bashSourceCommand(completionScriptPath),
      completionCommand,
      toAddToBashrc: bashrcLoader(
        targetCommandName,
        quotedPath,
        completionCommand,
      ),
      // Older installs used either the shared loader or a build-specific one.
      legacyBashrcLoaders: [
        bashrcLoader(
          targetCommandName,
          path.join(completionDir, legacy.file),
          `complete -F _${legacy.provider} ${targetCommandName}`,
        ),
        ...(native
          ? [
              bashrcLoader(
                targetCommandName,
                quotedPath,
                `complete -F _${provider} ${targetCommandName}`,
              ),
            ]
          : []),
      ],
      targetPath: completionScriptPath,
    },
  }
}

export function readBashrc() {
  const { homePath } = constants
  const file = homePath ? path.join(homePath, '.bashrc') : ''
  const content =
    file && fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      ? fs.readFileSync(file, 'utf8')
      : undefined
  return { file, content }
}

export function migrateBashrcLoaders(
  content: string,
  { legacyBashrcLoaders, toAddToBashrc }: BashrcDetails,
) {
  let found = content.includes(toAddToBashrc)
  for (const loader of legacyBashrcLoaders) {
    content = content.replaceAll(loader, () => {
      if (found) {
        return ''
      }
      found = true
      return toAddToBashrc
    })
  }
  return { content, found }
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

function bashDropInMarker() {
  const build = isSeaBuild() ? 'native' : 'npm'
  return `# Socket CLI ${build} Bash completion\n`
}

export function bashSourceCommand(file: string) {
  return `source ${bashQuote(file)}`
}

export function bashDropInPath(targetName: string) {
  // Bash discovers files by command name. Paths use manual registration.
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(targetName)) {
    return undefined
  }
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
    ? path.join(completionDir, 'completions', targetName)
    : undefined
}

export function isManagedBashDropIn(file: string): boolean {
  return (
    fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === true &&
    fs.readFileSync(file, 'utf8').startsWith(bashDropInMarker())
  )
}

export async function installBashDropIn(
  dropIn: string,
  {
    completionCommand,
    sourcingCommand,
  }: {
    sourcingCommand: string
    completionCommand: string
  },
  executable?: string,
): Promise<boolean> {
  if (!fs.lstatSync(dropIn, { throwIfNoEntry: false })) {
    const register = `${sourcingCommand} && ${completionCommand}`
    // Automatic setup only applies when this native binary owns socket.
    const loader = executable
      ? `if [[ "$(type -P socket)" -ef ${bashQuote(executable)} ]]; then
    ${register}
fi`
      : register
    try {
      await writeAtomicallyWithoutOverwrite(dropIn, temporary =>
        fs.promises.writeFile(temporary, `${bashDropInMarker()}${loader}\n`, {
          mode: 0o644,
        }),
      )
      return true
    } catch (error) {
      if (!isErrnoException(error) || error.code !== 'EEXIST') {
        throw error
      }
    }
  }
  return isManagedBashDropIn(dropIn)
}

function bashQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

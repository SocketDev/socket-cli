import fs from 'node:fs'
import path from 'node:path'

import constants from '../../constants.mts'
import {
  bashDropInPath,
  bashSourceCommand,
  getBashrcDetails,
  installBashDropIn,
} from '../../utils/completion.mts'

import type { CResult } from '../../types.mts'

export async function setupTabCompletion(targetName: string): Promise<
  CResult<{
    bashrcLoader: boolean
    dropIn?: string
    loadCommand: string
  }>
> {
  const result = getBashrcDetails(targetName)
  if (!result.ok) {
    return result
  }

  const { completionCommand, sourcingCommand, toAddToBashrc } = result.data

  updateInstalledTabCompletionScript(result.data)

  const bashrcPath = constants.homePath
    ? path.join(constants.homePath, '.bashrc')
    : ''
  const content =
    bashrcPath && fs.statSync(bashrcPath, { throwIfNoEntry: false })?.isFile()
      ? fs.readFileSync(bashrcPath, 'utf8')
      : ''
  const { legacyBashrcContent } = result.data
  const hasCurrentLoader = content.includes(toAddToBashrc)
  const hasLegacyLoader = content.includes(legacyBashrcContent)
  if (hasLegacyLoader) {
    let replacement = hasCurrentLoader ? '' : toAddToBashrc
    const updated = content.replaceAll(legacyBashrcContent, () => {
      const loader = replacement
      replacement = ''
      return loader
    })
    fs.writeFileSync(bashrcPath, updated, 'utf8')
  }

  // Keep an existing profile loader for shells without Bash Completion.
  const bashrcLoader = hasCurrentLoader || hasLegacyLoader
  const dropIn = bashrcLoader ? undefined : bashDropInPath(targetName)
  const installedDropIn =
    dropIn && (await installBashDropIn(dropIn, result.data))
      ? dropIn
      : undefined
  return {
    ok: true,
    data: {
      bashrcLoader,
      ...(installedDropIn ? { dropIn: installedDropIn } : {}),
      loadCommand: installedDropIn
        ? bashSourceCommand(installedDropIn)
        : `${sourcingCommand} && ${completionCommand}`,
    },
  }
}

export function updateInstalledTabCompletionScript({
  sourcePath,
  targetPath,
}: {
  sourcePath: string
  targetPath: string
}) {
  const directory = path.dirname(targetPath)
  const content = fs
    .readFileSync(sourcePath, 'utf8')
    .replaceAll(
      '%SOCKET_VERSION_TOKEN%',
      constants.ENV.INLINED_SOCKET_CLI_VERSION_HASH,
    )
  fs.mkdirSync(directory, { recursive: true })
  // Bash may source this file during an upgrade. Publish it in one rename.
  const temporaryDirectory = fs.mkdtempSync(path.join(directory, '.setup-'))
  try {
    const temporaryPath = path.join(temporaryDirectory, 'completion.bash')
    fs.writeFileSync(temporaryPath, content, 'utf8')
    fs.renameSync(temporaryPath, targetPath)
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

import fs from 'node:fs'
import path from 'node:path'

import constants from '../../constants.mts'
import { getBashrcDetails } from '../../utils/completion.mts'
import { debugFn } from '../../utils/debug.mts'

import type { CResult } from '../../types.mts'

export async function setupTabCompletion(targetName: string): Promise<
  CResult<{
    actions: string[]
    bashrcPath: string
    bashrcUpdated: boolean
    completionCommand: string
    foundBashrc: boolean
    sourcingCommand: string
    targetName: string
    targetPath: string
  }>
> {
  const result = getBashrcDetails(targetName)
  if (!result.ok) {
    return result
  }

  const { completionCommand, sourcingCommand, targetPath, toAddToBashrc } =
    result.data

  // Target dir is something like ~/.local/share/socket/settings/completion (linux)
  const targetDir = path.dirname(targetPath)
  debugFn('notice', 'target: path + dir', targetPath, targetDir)

  if (!fs.existsSync(targetDir)) {
    debugFn('notice', 'create: target dir')
    fs.mkdirSync(targetDir, { recursive: true })
  }

  updateInstalledTabCompletionScript(result.data)

  let bashrcUpdated = false

  // Add to ~/.bashrc if not already there
  const bashrcPath = constants.homePath
    ? path.join(constants.homePath, '.bashrc')
    : ''

  const foundBashrc = Boolean(bashrcPath && fs.existsSync(bashrcPath))

  if (foundBashrc) {
    const content = fs.readFileSync(bashrcPath, 'utf8')
    const { legacyBashrcContent } = result.data
    if (content.includes(legacyBashrcContent)) {
      const replacement = content.includes(toAddToBashrc) ? '' : toAddToBashrc
      const updated = content.replaceAll(legacyBashrcContent, () => replacement)
      fs.writeFileSync(bashrcPath, updated, 'utf8')
      bashrcUpdated = true
    } else if (!content.includes(toAddToBashrc)) {
      const separator = content && !content.endsWith('\n') ? '\n' : ''
      fs.appendFileSync(bashrcPath, separator + toAddToBashrc)
      bashrcUpdated = true
    }
  }

  return {
    ok: true,
    data: {
      actions: [
        `Installed the tab completion script in ${targetPath}`,
        bashrcUpdated
          ? 'Added tab completion loader to ~/.bashrc'
          : foundBashrc
            ? 'Tab completion already found in ~/.bashrc'
            : 'No ~/.bashrc found so tab completion was not completely installed',
      ],
      bashrcPath,
      bashrcUpdated,
      completionCommand,
      foundBashrc,
      sourcingCommand,
      targetName,
      targetPath,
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
  const content = fs.readFileSync(sourcePath, 'utf8')
  fs.writeFileSync(
    targetPath,
    content.replaceAll(
      '%SOCKET_VERSION_TOKEN%',
      constants.ENV.INLINED_SOCKET_CLI_VERSION_HASH,
    ),
    'utf8',
  )
}

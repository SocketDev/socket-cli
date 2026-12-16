import fs from 'node:fs'
import path from 'node:path'

import constants from '../../constants.mts'
import {
  bashDropInPath,
  getBashrcDetails,
  installBashDropIn,
  migrateBashrcLoaders,
  readBashrc,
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

  const { completionCommand, sourcingCommand } = result.data

  updateInstalledTabCompletionScript(result.data)

  const bashrc = readBashrc()
  const original = bashrc.content ?? ''
  const { content, found: bashrcLoader } = migrateBashrcLoaders(
    original,
    result.data,
  )
  if (content !== original) {
    fs.writeFileSync(bashrc.file, content, 'utf8')
  }

  // Keep an existing profile loader for shells without Bash Completion.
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
      loadCommand: `${sourcingCommand} && ${completionCommand}`,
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
  if (
    fs.lstatSync(targetPath, { throwIfNoEntry: false })?.isFile() &&
    fs.readFileSync(targetPath, 'utf8') === content
  ) {
    return
  }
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

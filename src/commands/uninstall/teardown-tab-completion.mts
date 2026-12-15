import fs from 'node:fs'
import path from 'node:path'

import constants from '../../constants.mts'
import {
  bashDropInPath,
  getBashrcDetails,
  isManagedBashDropIn,
} from '../../utils/completion.mts'

import type { CResult } from '../../types.mts'

export async function teardownTabCompletion(
  targetName: string,
): Promise<CResult<{ action: string; left: string[] }>> {
  const result = getBashrcDetails(targetName)
  if (!result.ok) {
    return result
  }

  const { legacyBashrcContent, toAddToBashrc } = result.data

  const dropIn = bashDropInPath(targetName)
  const removedDropIn = !!dropIn && isManagedBashDropIn(dropIn)
  if (removedDropIn) {
    fs.unlinkSync(dropIn)
  }

  const bashrc = constants.homePath
    ? path.join(constants.homePath, '.bashrc')
    : ''
  const content =
    bashrc && fs.statSync(bashrc, { throwIfNoEntry: false })?.isFile()
      ? fs.readFileSync(bashrc, 'utf8')
      : undefined
  const updated = content
    ?.replaceAll(toAddToBashrc, '')
    .replaceAll(legacyBashrcContent, '')
  const left = findRemainingCompletionSetups(updated ?? '')
  if (updated !== undefined && updated !== content) {
    fs.writeFileSync(bashrc, updated, 'utf8')
    return {
      ok: true,
      data: { action: 'removed', left },
      message: 'Removed completion from ~/.bashrc',
    }
  }
  if (removedDropIn) {
    return {
      ok: true,
      data: { action: 'removed', left },
      message: 'Removed the Bash completion file',
    }
  }
  return {
    ok: true,
    data: { action: content === undefined ? 'not found' : 'missing', left },
    message: 'No Socket completion entry found for this command.',
  }
}

function findRemainingCompletionSetups(bashrc: string): string[] {
  return bashrc
    .split('\n')
    .map(s => s.trim())
    .flatMap(line => {
      const match = /^# Socket CLI completion for "([^"]+)"$/.exec(line)
      return match ? [match[1]!] : []
    })
}

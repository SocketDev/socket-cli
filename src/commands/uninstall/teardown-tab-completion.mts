import fs from 'node:fs'

import {
  bashDropInPath,
  getBashrcDetails,
  isManagedBashDropIn,
  readBashrc,
} from '../../utils/completion.mts'

import type { CResult } from '../../types.mts'

export async function teardownTabCompletion(
  targetName: string,
): Promise<CResult<{ action: string; left: string[] }>> {
  const result = getBashrcDetails(targetName, false)
  if (!result.ok) {
    return result
  }

  const { legacyBashrcLoaders, toAddToBashrc } = result.data

  const dropIn = bashDropInPath(targetName)
  const removedDropIn = !!dropIn && isManagedBashDropIn(dropIn)
  if (removedDropIn) {
    fs.unlinkSync(dropIn)
  }

  const { content, file } = readBashrc()
  const updated = legacyBashrcLoaders.reduce(
    (text, loader) => text?.replaceAll(loader, ''),
    content?.replaceAll(toAddToBashrc, ''),
  )
  const left = findRemainingCompletionSetups(updated ?? '')
  if (updated !== undefined && updated !== content) {
    fs.writeFileSync(file, updated, 'utf8')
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

import fs from 'node:fs'
import path from 'node:path'

import { isSeaBuild } from '../../build-target.mts'
import constants from '../../constants.mts'
import {
  getBashrcDetails,
  isManagedNativeBashDropIn,
  nativeBashDropIn,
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

  const dropIn =
    targetName === 'socket' && isSeaBuild() ? nativeBashDropIn() : undefined
  const removedDropIn = !!dropIn && isManagedNativeBashDropIn(dropIn)
  if (removedDropIn) {
    fs.unlinkSync(dropIn)
  }

  const bashrc = constants.homePath
    ? path.join(constants.homePath, '.bashrc')
    : ''
  const content =
    bashrc && fs.existsSync(bashrc)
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
    message:
      content === undefined
        ? '~/.bashrc not found, skipping'
        : `Completion was not found in ~/.bashrc${left.length ? ' (you may need to manually edit your .bashrc to clean this up...)' : ''}`,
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

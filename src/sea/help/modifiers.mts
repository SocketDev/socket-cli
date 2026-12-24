import { matchesReportShortcut } from '../../utils/terminal/report-actions.mts'
import { isMac } from '../../utils/terminal/session.mts'

import type { KeyEvent } from '@opentui/core'

// Kitty keyboard events use Super for Command. Meta is Option.
export function reportShortcut(
  key: Pick<KeyEvent, 'name' | 'shift' | 'meta' | 'hyper' | 'super' | 'ctrl'>,
  name: 'a' | 's',
) {
  return matchesReportShortcut(key, name, isMac)
}

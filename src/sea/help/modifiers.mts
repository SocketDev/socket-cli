import { isMac } from '../../utils/terminal/session.mts'

import type { KeyEvent } from '@opentui/core'

// Kitty keyboard events use Super for Command. Meta is Option.
export function reportShortcut(
  key: Pick<KeyEvent, 'name' | 'shift' | 'meta' | 'hyper' | 'super' | 'ctrl'>,
  name: 'a' | 's',
) {
  return (
    key.name === name &&
    !key.shift &&
    !key.meta &&
    !key.hyper &&
    (isMac ? key.super && !key.ctrl : key.ctrl && !key.super)
  )
}

import { isMac } from '../../utils/terminal/session.mts'

import type { MouseEvent } from '@opentui/core'

// iTerm maps Command to the SGR mouse Meta bit, named alt by OpenTUI.
export function linkModifier(event: MouseEvent) {
  return isMac
    ? event.modifiers.alt && !event.modifiers.ctrl
    : event.modifiers.ctrl
}

export function linkModifierKey(name: string) {
  return isMac
    ? name === 'leftsuper' || name === 'rightsuper'
    : name === 'leftctrl' || name === 'rightctrl'
}

// iTerm can report Command on mouse movement without sending a standalone
// key event. Read only aggregate session flags, never individual keystrokes.
export function commandHeld() {
  const ffi = process.getBuiltinModule('node:ffi') as
    | {
        dlopen(
          path: string,
          symbols: object,
        ): {
          functions: { CGEventSourceFlagsState(state: number): bigint }
        }
      }
    | undefined
  if (!ffi) {
    return undefined
  }
  const { functions } = ffi.dlopen(
    '/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics',
    { CGEventSourceFlagsState: { arguments: ['i32'], return: 'u64' } },
  )
  // Combined session state (0). Match Command without Control.
  const command = 1n << 20n
  const control = 1n << 18n
  return () =>
    (functions.CGEventSourceFlagsState(0) & (command | control)) === command
}

export function watchModifier(
  update: (active: boolean) => void,
  read = commandHeld,
) {
  let timer: ReturnType<typeof setInterval> | undefined
  let held: (() => boolean) | undefined
  let reportsKeys = false
  function stop() {
    clearInterval(timer)
    timer = undefined
  }
  return {
    start() {
      if (timer || reportsKeys) {
        return
      }
      try {
        held ??= read()
        if (held) {
          let previous = held()
          timer = setInterval(() => {
            const next = held!()
            if (previous !== next) {
              previous = next
              update(next)
            }
          }, 32)
        }
      } catch {
        // Keep using mouse and terminal key events if CoreGraphics is unavailable.
        reportsKeys = true
      }
    },
    stop,
    reported() {
      reportsKeys = true
      stop()
    },
  }
}

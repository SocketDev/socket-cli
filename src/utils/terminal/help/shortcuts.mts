export function helpShortcuts(mac: boolean) {
  return {
    enter: mac ? '↵' : 'Enter',
    pageup: mac ? '↑' : 'PgUp',
    pagedown: mac ? '↓' : 'PgDn',
  }
}

export function helpLegend(mac: boolean, commands: boolean) {
  const { enter, pagedown, pageup } = helpShortcuts(mac)
  return [
    { action: 'Move', keys: { up: '↑', down: '↓' } },
    ...(commands
      ? [
          { action: 'Expand', keys: { right: '⇄' } },
          { action: 'Details', keys: { enter } },
        ]
      : []),
    {
      action: 'Scroll',
      keys: mac
        ? { modifier: 'fn+', pageup, pagedown }
        : { pageup, separator: '/', pagedown },
    },
    { action: 'Quit', keys: { q: 'q' } },
  ]
}

// Key repeat extends the highlight without redrawing the same legend.
export function shortcutFeedback(show: (key: string) => void) {
  let active = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  function set(key: string) {
    if (active !== key) {
      active = key
      show(key)
    }
  }
  function clear() {
    clearTimeout(timer)
    set('')
  }
  return {
    clear,
    press(key: string) {
      clearTimeout(timer)
      set(key === 'left' ? 'right' : key)
      timer = setTimeout(clear, 500)
    },
    dispose() {
      clearTimeout(timer)
    },
  }
}

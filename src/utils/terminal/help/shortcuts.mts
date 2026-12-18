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

export type LegendGroup = { action: string; keys: Record<string, string> }

export function reportLegend(
  kind: 'analytics' | 'table' | 'details' | 'images' | 'save',
  mac: boolean,
  exportable = false,
): LegendGroup[] {
  if (kind === 'save') {
    return [
      { action: 'Save', keys: { enter: helpShortcuts(mac).enter } },
      { action: 'Cancel', keys: { escape: 'esc' } },
    ]
  }
  const arrows = { up: '↑', down: '↓' }
  const zoom = {
    action: 'Zoom',
    keys: { plus: '+', separator: '/', minus: '-' },
  }
  const quit = {
    action: 'Quit',
    keys: { q: 'q', separator: '/', escape: 'esc' },
  }
  const save = { action: '<path.csv>', keys: { save: ':save' } }
  if (kind === 'details') {
    return [
      { action: 'Scroll', keys: arrows },
      { action: 'Back', keys: { escape: 'esc' } },
      ...(exportable ? [save] : []),
      { action: 'Quit', keys: { q: 'q' } },
    ]
  }
  if (kind === 'analytics') {
    return [
      zoom,
      { action: 'Sample', keys: { sample: '●' } },
      { action: 'Alerts', keys: { a: 'A' } },
      { action: 'Scroll', keys: arrows },
      ...(exportable ? [save] : []),
      quit,
    ]
  }
  return [
    { action: 'Move', keys: arrows },
    ...(kind === 'images'
      ? [zoom]
      : [{ action: 'Open details', keys: { enter: '↵' } }]),
    ...(kind === 'images' || exportable ? [save] : []),
    quit,
  ]
}

export function zoomDirection(key: string) {
  return ['+', '=', 'kpplus', 'kpequal'].includes(key)
    ? 1
    : key === '-' || key === 'kpminus'
      ? -1
      : 0
}

export function helpShortcuts(mac: boolean) {
  return {
    enter: mac ? '↵' : 'Enter',
    pageup: mac ? '↑' : 'PgUp',
    pagedown: mac ? '↓' : 'PgDn',
  }
}

export type LegendGroup = { action: string; keys: Record<string, string> }

const move = { action: 'Move', keys: { up: '↑', down: '↓' } }
const zoom = { action: 'Zoom', keys: { plus: '+', separator: '/', minus: '-' } }
const details = { action: 'Details', keys: { enter: '↵' } }

const quit = {
  action: 'Quit',
  keys: { q: 'q', separator: '/', escape: 'esc' },
}

// Keep navigation first, then view controls and exits.
export function helpLegend(mac: boolean, commands: boolean): LegendGroup[] {
  const { pagedown, pageup } = helpShortcuts(mac)
  const groups: LegendGroup[] = [
    move,
    {
      action: 'Page',
      keys: mac
        ? { modifier: 'fn+', pageup, pagedown }
        : { pageup, separator: '/', pagedown },
    },
  ]
  if (commands) {
    groups.push({ action: 'Expand', keys: { right: '⇄' } }, details)
  }
  groups.push(quit)
  return groups
}

// Key repeat extends the highlight without redrawing the same legend.
export function shortcutFeedback(show: (key: string) => void, duration = 500) {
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
      timer = setTimeout(clear, duration)
    },
    dispose() {
      clearTimeout(timer)
    },
  }
}

export function reportLegend(
  kind: 'analytics' | 'table' | 'details' | 'images' | 'empty',
  mac: boolean,
  action?: 'save' | 'check',
): LegendGroup[] {
  const groups: LegendGroup[] = kind === 'empty' ? [] : [move]
  if (kind === 'images' || kind === 'analytics') {
    groups.push(zoom)
  }
  if (kind === 'images' && action) {
    groups.push({
      action: action === 'save' ? 'Save' : 'Recheck',
      keys: { enter: helpShortcuts(mac).enter },
    })
  }
  if (kind === 'table') {
    groups.push(details)
  }
  if (kind === 'details') {
    groups.push(
      { action: 'Back', keys: { escape: 'esc' } },
      { action: 'Quit', keys: { q: 'q' } },
    )
  } else {
    groups.push(quit)
  }
  return groups
}

export function zoomDirection(key: string) {
  return ['+', '=', 'kpplus', 'kpequal'].includes(key)
    ? 1
    : key === '-' || key === '−' || key === 'kpminus'
      ? -1
      : 0
}

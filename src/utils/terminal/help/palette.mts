export const mintRgb = [146, 219, 210] as const
export const warningRgb = [255, 163, 92] as const

function hex(rgb: readonly number[]) {
  return '#' + rgb.map(value => value.toString(16).padStart(2, '0')).join('')
}

// The terminal keeps a dark canvas under both sets of accent colors.
export const terminalColors = {
  warning: hex(warningRgb),
  error: '#efa3ab',
  bg: '#18181b',
  ink: '#f4f4f5',
  text: '#e3e2e5',
  description: '#cbc9d0',
  label: '#bbb3be',
  disabled: '#94949d',
  disabledBg: '#202023',
  actionHover: '#242629',
  hint: '#a6bcd0',
  border: '#73717c',
  rule: '#424249',
  canvas: '#66666c',
  checker: '#4a4a50',
} as const

export const mint = hex(mintRgb)

// Keep the Deprecated section and its commands neutral in both themes.
export const deprecatedSelection = {
  accent: terminalColors.description,
  border: terminalColors.disabled,
  fill: terminalColors.actionHover,
} as const

export const helpPalette = {
  dark: {
    accent: '#e3c1ff',
    border: '#c4a8da',
    fill: '#29202e',
    pressed: '#4b3e54',
    hover: '#343438',
    shortcut: mint,
  },
  light: {
    accent: '#7fb4df',
    border: '#8cacc7',
    fill: '#232e39',
    pressed: '#3a4a58',
    hover: '#30363c',
    shortcut: mint,
  },
} as const

// The browser captures one corner per distinct fill and outline. Keep the
// native renderer, capture script and asset audit on this same list.
export function helpRowStyles(
  colors: (typeof helpPalette)[keyof typeof helpPalette],
) {
  return {
    selected: [colors.fill, colors.border],
    open: [colors.fill],
    hover: [colors.hover],
    focus: [undefined, colors.shortcut],
    hoverFocus: [colors.hover, colors.shortcut],
    deprecated: [deprecatedSelection.fill, deprecatedSelection.border],
    deprecatedOpen: [deprecatedSelection.fill],
  } as const
}

export function helpCornerKey(fill?: string, border?: string) {
  return (fill ?? '') + '/' + (border ?? '')
}

export const terminalScrollbar = {
  gutter: 1,
  thumb: '#9a9ea3',
  track: '#252527',
} as const

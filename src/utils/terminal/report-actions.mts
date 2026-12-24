// Shared by the native reports and standalone browser previews.
export const saveIcon = '💾'

export const reportLabels = {
  export: 'csv',
}

export function csvName(report: string) {
  return report + '.csv'
}

export function csvHint(mac: boolean) {
  return 'Click to save CSV (' + (mac ? '⌘' : 'Ctrl') + '+s)'
}

export function matchesReportShortcut(
  key: {
    name: string
    ctrl: boolean
    super?: boolean | undefined
    meta: boolean
    shift: boolean
    hyper?: boolean | undefined
  },
  name: 'a' | 's',
  mac: boolean,
) {
  return (
    key.name === name &&
    !key.shift &&
    !key.meta &&
    !key.hyper &&
    (mac ? !!key.super && !key.ctrl : key.ctrl && !key.super)
  )
}

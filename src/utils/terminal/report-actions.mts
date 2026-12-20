// Shared by the native reports and standalone browser previews.
export const saveIcon = '💾'

export const reportLabels = {
  details: 'Details',
  imagePreview: 'Image preview',
  export: 'csv ' + saveIcon,
}

export function csvName(report: string) {
  return report + '.csv'
}

export function csvHint(mac: boolean) {
  return 'Click to save CSV (' + (mac ? '⌘' : 'Ctrl') + '+s)'
}

// Shared by the native reports and standalone browser previews.
export const reportLabels = {
  details: 'Details',
  export: 'csv ↗',
  missing: 'Type :save followed by a file name, e.g. :save images.csv',
  extension: 'Choose a file ending in .csv.',
}

export function saveDestination(value: string) {
  const file = /^:save\s+(.+)$/u.exec(value.trim())?.[1]?.trim()
  if (!file) {
    throw new Error(reportLabels.missing)
  }
  if (!/\.csv$/iu.test(file)) {
    throw new Error(reportLabels.extension)
  }
  return file
}

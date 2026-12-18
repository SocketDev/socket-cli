// Shared by the native report and the standalone browser preview.
export const reportLabels = {
  details: 'Details',
  export: 'Create CSV ↗',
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

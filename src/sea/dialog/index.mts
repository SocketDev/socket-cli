import { linuxDialog } from './linux.mts'
import { macDialog } from './mac.mts'
import { windowsDialog } from './windows.mts'

import type { Ffi } from './ffi.mts'

// Only the dialog child loads FFI. The main CLI keeps rendering and handling input.
export function runSaveDialog(csv?: string) {
  if (csv !== undefined && !/^[a-z-]+\.csv$/u.test(csv)) {
    throw new Error('Invalid suggested report name')
  }
  const ffi = process.getBuiltinModule('node:ffi') as Ffi
  switch (process.platform) {
    case 'darwin':
      return macDialog(ffi, csv)
    case 'linux':
      return linuxDialog(ffi, csv)
    case 'win32':
      return windowsDialog(ffi, csv)
    default:
      throw new Error('Unsupported desktop')
  }
}

// The standalone OpenTUI preview runs this file directly with Node.
if (import.meta.main) {
  process.stdout.write(runSaveDialog(process.argv[2]) ?? '')
}

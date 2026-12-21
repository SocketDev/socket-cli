import { type Ffi, bindings } from './ffi.mts'

// Windows stores the first three fields of each GUID in little-endian order.
function guid(text: string) {
  const bytes = Buffer.from(text.replaceAll('-', ''), 'hex')
  bytes.subarray(0, 4).swap32()
  bytes.subarray(4, 8).swap16()
  return bytes
}

function wide(text: string) {
  return Buffer.from(text + '\0', 'utf16le')
}

function check(result: number) {
  if (result < 0) {
    throw new Error('Windows file dialog failed')
  }
}

const readPointer = (out: Buffer) => {
  const pointer = out.readBigUInt64LE()
  if (!pointer) {
    throw new Error('Missing Windows dialog result')
  }
  out.fill(0)
  return pointer
}

// IFileDialog and IShellItem are COM interfaces. Slots include IUnknown
// and IModalWindow. See the definitions in the Windows SDK's ShObjIdl.h.
export function windowsDialog(ffi: Ffi, csv?: string) {
  const ole = bindings(ffi, 'ole32.dll')
  const kernel = bindings(ffi, 'kernel32.dll')
  const method = (object: bigint, slot: number) =>
    ffi.getUint64(ffi.getUint64(object, 0), slot * 8)
  const release = (object: bigint) =>
    ole(method(object, 2), 'u32', 'pointer')(object)
  const classId = guid(
    csv
      ? 'C0B4E2F3-BA21-4773-8DBA-335EC946EB8B'
      : 'DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7',
  )
  const fileDialog = guid('42F85136-DB7E-439C-85F1-E4075D135FC8')
  const out = Buffer.alloc(8)
  check(ole('CoInitializeEx', 'i32', 'pointer', 'u32')(0n, 2)) // Apartment-threaded.
  try {
    check(
      ole(
        'CoCreateInstance',
        'i32',
        'buffer',
        'pointer',
        'u32',
        'buffer',
        'buffer',
      )(classId, 0n, 1, fileDialog, out),
    )
    const dialog = readPointer(out)
    try {
      const setText = (slot: number, value: string) =>
        check(
          ole(
            method(dialog, slot),
            'i32',
            'pointer',
            'buffer',
          )(dialog, wide(value)),
        )
      const options = Buffer.alloc(4)
      check(
        ole(method(dialog, 10), 'i32', 'pointer', 'buffer')(dialog, options),
      )
      // FOS_FORCEFILESYSTEM and, for images, FOS_PICKFOLDERS.
      check(
        ole(
          method(dialog, 9),
          'i32',
          'pointer',
          'u32',
        )(dialog, (options.readUInt32LE() | 0x40 | (csv ? 0 : 0x20)) >>> 0),
      )
      setText(17, csv ? 'Save CSV' : 'Save optimized images')
      if (csv) {
        setText(15, csv) // SetFileName
        setText(22, 'csv') // SetDefaultExtension
      }
      const result = ole(
        method(dialog, 3),
        'i32',
        'pointer',
        'pointer',
      )(dialog, 0n)
      if (result >>> 0 === 0x800704c7) {
        // HRESULT_FROM_WIN32(ERROR_CANCELLED)
        return undefined
      }
      check(result)
      check(ole(method(dialog, 20), 'i32', 'pointer', 'buffer')(dialog, out))
      const item = readPointer(out)
      try {
        // IShellItem::GetDisplayName(SIGDN_FILESYSPATH) returns an owned PWSTR.
        check(
          ole(
            method(item, 5),
            'i32',
            'pointer',
            'u32',
            'buffer',
          )(item, 0x80058000, out),
        )
        const name = readPointer(out)
        try {
          const length = kernel('lstrlenW', 'i32', 'pointer')(name)
          return ffi.toBuffer(name, length * 2).toString('utf16le')
        } finally {
          ole('CoTaskMemFree', 'void', 'pointer')(name)
        }
      } finally {
        release(item)
      }
    } finally {
      release(dialog)
    }
  } finally {
    ole('CoUninitialize', 'void')()
  }
}

import { fileURLToPath } from 'node:url'

import { expect, it, vi } from 'vitest'

import { runSaveDialog } from '../../../../src/sea/dialog/index.mts'
import { linuxDialog } from '../../../../src/sea/dialog/linux.mts'
import { macDialog } from '../../../../src/sea/dialog/mac.mts'

import type { Ffi } from '../../../../src/sea/dialog/ffi.mts'

function library<T>(methods: Record<string, T>) {
  const names = Object.keys(methods)
  const dlopen = vi.fn(() => ({
    lib: {
      getSymbol: (name: string) => BigInt(names.indexOf(name) + 1),
      toFunction: (address: bigint) => methods[names[Number(address) - 1]!],
    },
  }))
  const ffi: Ffi = {
    dlopen,
    getUint64: vi.fn(),
    toString: vi.fn(() => '/tmp/Résumé.csv'),
    toBuffer: vi.fn(),
  }
  return { ffi, dlopen }
}

function gtkFixture({ dialog = 2n, display = 1, file = 3n, reply = -3 } = {}) {
  const name = vi.fn()
  const free = vi.fn()
  const unref = vi.fn()
  const create = vi.fn(() => dialog)
  const { ffi } = library({
    gtk_init_check: () => display,
    gtk_file_chooser_native_new: create,
    gtk_file_chooser_set_current_name: name,
    gtk_native_dialog_run: () => reply,
    gtk_file_chooser_get_filename: () => file,
    g_object_unref: unref,
    g_free: free,
  })
  return { ffi, name, free, unref, create }
}

it.each(['report.csv', undefined])(
  'configures GTK for %s and frees its objects',
  csv => {
    const { create, ffi, free, name, unref } = gtkFixture()
    expect(linuxDialog(ffi, csv)).toBe('/tmp/Résumé.csv')
    expect(create).toHaveBeenCalledWith(
      csv ? 'Save CSV' : 'Save optimized images',
      0n,
      csv ? 1 : 2,
      csv ? 'Save' : 'Choose',
      'Cancel',
    )
    expect(name.mock.calls).toEqual(csv ? [[2n, csv]] : [])
    expect(free).toHaveBeenCalledExactlyOnceWith(3n)
    expect(unref).toHaveBeenCalledExactlyOnceWith(2n)
  },
)

it('distinguishes GTK cancel, a failed desktop, and a nonlocal selection', () => {
  const cancel = gtkFixture({ reply: 0 })
  expect(linuxDialog(cancel.ffi)).toBeUndefined()
  expect(cancel.free).not.toHaveBeenCalled()
  expect(cancel.unref).toHaveBeenCalledExactlyOnceWith(2n)
  expect(() => linuxDialog(gtkFixture({ display: 0 }).ffi)).toThrow(
    'No GTK display',
  )
  expect(() => linuxDialog(gtkFixture({ dialog: 0n }).ffi)).toThrow(
    'Could not open GTK',
  )
  const nonlocal = gtkFixture({ file: 0n })
  expect(() => linuxDialog(nonlocal.ffi)).toThrow('No local path selected')
  expect(nonlocal.unref).toHaveBeenCalledExactlyOnceWith(2n)
  expect(() => linuxDialog(library({}).ffi)).toThrow(
    'Missing system dialog function',
  )
})

function appKitFixture({ file = 4n, panel = 2n, reply = 1n } = {}) {
  const selectors = new Map<bigint, string>()
  const pop = vi.fn()
  const sends: Array<[bigint, string | undefined, unknown]> = []
  const { ffi } = library({
    objc_getClass: () => 1n,
    sel_registerName: (name: string) => {
      const id = BigInt(selectors.size + 1)
      selectors.set(id, name)
      return id
    },
    objc_autoreleasePoolPush: () => 5n,
    objc_autoreleasePoolPop: pop,
    objc_msgSend: (receiver: bigint, selector: bigint, arg?: unknown) => {
      const name = selectors.get(selector)
      sends.push([receiver, name, arg])
      switch (name) {
        case 'savePanel':
        case 'openPanel':
          return panel
        case 'runModal':
          return reply
        case 'fileSystemRepresentation':
          return file
        default:
          return 3n
      }
    },
  })
  return { ffi, pop, sends }
}

it.each(['report.csv', undefined])(
  'configures AppKit for %s and releases its pool',
  csv => {
    const { ffi, pop, sends } = appKitFixture()
    expect(macDialog(ffi, csv)).toBe('/tmp/Résumé.csv')
    expect(sends).toContainEqual([
      1n,
      csv ? 'savePanel' : 'openPanel',
      undefined,
    ])
    expect(sends).toContainEqual(
      csv
        ? [2n, 'setNameFieldStringValue:', 3n]
        : [2n, 'setCanChooseDirectories:', 1],
    )
    expect(pop).toHaveBeenCalledExactlyOnceWith(5n)
  },
)

it('releases the AppKit pool on cancel and when the panel or local path is missing', () => {
  const cancel = appKitFixture({ reply: 0n })
  expect(macDialog(cancel.ffi)).toBeUndefined()
  const missing = appKitFixture({ panel: 0n })
  expect(() => macDialog(missing.ffi)).toThrow('Could not open AppKit')
  const nonlocal = appKitFixture({ file: 0n })
  expect(() => macDialog(nonlocal.ffi)).toThrow('No local path selected')
  for (const fixture of [cancel, missing, nonlocal]) {
    expect(fixture.pop).toHaveBeenCalledExactlyOnceWith(5n)
  }
})

it.each([
  ['darwin', '/System/Library/Frameworks/AppKit.framework/AppKit'],
  ['linux', 'libgtk-3.so.0'],
  ['win32', 'ole32.dll'],
])('chooses the %s system library', (platform, systemLibrary) => {
  const target = Object.getOwnPropertyDescriptor(process, 'platform')!
  const firstLoad = new Error('attempted to open a system library')
  const ffi = vi.spyOn(process, 'getBuiltinModule').mockReturnValue({
    dlopen: vi.fn(() => {
      throw firstLoad
    }),
  } as never)
  try {
    Object.defineProperty(process, 'platform', { ...target, value: platform })
    expect(() => runSaveDialog()).toThrow(firstLoad)
    expect(ffi.mock.results[0]?.value.dlopen).toHaveBeenCalledWith(
      systemLibrary,
    )
  } finally {
    Object.defineProperty(process, 'platform', target)
    ffi.mockRestore()
  }
})

it('rejects unsupported desktop platforms', () => {
  const target = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    Object.defineProperty(process, 'platform', { ...target, value: 'aix' })
    expect(() => runSaveDialog()).toThrow('Unsupported desktop')
  } finally {
    Object.defineProperty(process, 'platform', target)
  }
})

it('prints just the selected path when Node starts the dialog module directly', async ({
  onTestFinished,
}) => {
  const argv = process.argv
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const module = '../../../../src/sea/dialog/index.mts'
  const fixture = gtkFixture()
  const ffi = vi
    .spyOn(process, 'getBuiltinModule')
    .mockReturnValue(fixture.ffi as never)
  const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  onTestFinished(() => {
    process.argv = argv
    Object.defineProperty(process, 'platform', platform)
    output.mockRestore()
    ffi.mockRestore()
  })
  process.argv = [
    process.execPath,
    fileURLToPath(new URL(module, import.meta.url)),
    'report.csv',
  ]
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
  vi.resetModules()
  await import('../../../../src/sea/dialog/index.mts')
  expect(output).toHaveBeenCalledWith('/tmp/Résumé.csv')
})

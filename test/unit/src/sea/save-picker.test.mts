import { EventEmitter } from 'node:events'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { runSaveDialog } from '../../../../src/sea/dialog/index.mts'
import { windowsDialog } from '../../../../src/sea/dialog/windows.mts'
import { pickDestination } from '../../../../src/sea/save-picker.mts'

const isSea = vi.hoisted(() => vi.fn(() => true))
vi.mock('../../../../src/sea/runtime.mts', () => ({ isSea }))

const run = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: Object.assign(vi.fn(), {
    [Symbol.for('nodejs.util.promisify.custom')]: run,
  }),
}))

const selected = path.resolve('reports Q4')
function desktop() {
  vi.stubEnv('SSH_CONNECTION', undefined)
  vi.stubEnv('SSH_TTY', undefined)
  vi.stubEnv('DISPLAY', ':0')
  vi.stubEnv('WAYLAND_DISPLAY', undefined)
  return Object.assign(new EventEmitter(), {
    isDestroyed: false,
  }) as unknown as Parameters<typeof pickDestination>[0]
}

afterEach(() => {
  vi.unstubAllEnvs()
  run.mockReset()
})

it('opens the same executable for Save As and Choose Folder, with no write on Cancel', async () => {
  const renderer = desktop()
  run
    .mockResolvedValueOnce({ stdout: '' })
    .mockResolvedValueOnce({ stdout: selected })
  expect(await pickDestination(renderer, 'audit-log.csv')).toBeUndefined()
  expect(await pickDestination(renderer)).toBe(selected)
  const options = { signal: expect.any(AbortSignal), windowsHide: true }
  expect(run).toHaveBeenNthCalledWith(
    1,
    process.execPath,
    ['sea', 'save-dialog', 'audit-log.csv'],
    options,
  )
  expect(run).toHaveBeenNthCalledWith(
    2,
    process.execPath,
    ['sea', 'save-dialog'],
    options,
  )
  expect(renderer.listenerCount('destroy')).toBe(0)
})

it('launches the dialog module directly from the Node preview', async () => {
  isSea.mockReturnValueOnce(false)
  run.mockResolvedValueOnce({ stdout: selected })
  expect(await pickDestination(desktop(), 'images.csv')).toBe(selected)
  expect(run.mock.calls[0]![1]).toEqual([
    path.resolve('src/sea/dialog/index.mts'),
    'images.csv',
  ])
})

it('allows a retry after the dialog process fails', async () => {
  const renderer = desktop()
  run
    .mockRejectedValueOnce(new Error('failed'))
    .mockResolvedValueOnce({ stdout: selected })
  await expect(pickDestination(renderer)).rejects.toThrow('file picker')
  expect(await pickDestination(renderer)).toBe(selected)
})

it('never launches on a remote host or without a Linux desktop', async () => {
  const renderer = desktop()
  vi.stubEnv('SSH_CONNECTION', 'fixture')
  await expect(pickDestination(renderer)).rejects.toThrow('desktop session')
  if (process.platform === 'linux') {
    vi.stubEnv('SSH_CONNECTION', undefined)
    vi.stubEnv('DISPLAY', undefined)
    await expect(pickDestination(renderer)).rejects.toThrow('desktop session')
  }
  expect(run).not.toHaveBeenCalled()
})

it('ignores duplicate clicks and stale selections after closing a report', async () => {
  const renderer = desktop()
  run.mockResolvedValue({ stdout: selected })
  const first = pickDestination(renderer)
  const second = pickDestination(renderer, 'images.csv')
  Object.assign(renderer, { isDestroyed: true })
  renderer.emit('destroy')
  expect(run.mock.calls[0]![2].signal.aborted).toBe(true)
  expect(await first).toBeUndefined()
  expect(await second).toBeUndefined()
  expect(run).toHaveBeenCalledOnce()
})

it.each(['relative.csv', selected + '\nother'])(
  'rejects an invalid picker response %s',
  async stdout => {
    run.mockResolvedValue({ stdout })
    await expect(pickDestination(desktop())).rejects.toThrow('valid path')
  },
)

it('rejects a path in place of a suggested file name before loading any libraries', () => {
  expect(() => runSaveDialog('../report.csv')).toThrow(
    'Invalid suggested report name',
  )
})

const output =
  (address: bigint) =>
  (...args: Buffer[]) => {
    args.at(-1)!.writeBigUInt64LE(address)
    return 0
  }

// Fake COM objects with separate vtables for IFileDialog and IShellItem.
// This also exercises Cancel on CI hosts that cannot show a GUI.
function winFixture(result = 0, pathAddress = 300n) {
  const file = 'C:\\Été\\报告.csv'
  const release = vi.fn()
  const free = vi.fn()
  const uninitialize = vi.fn()
  const options = vi.fn(() => 0)
  const filename = vi.fn(() => 0)
  const symbols = [
    'CoInitializeEx',
    'CoCreateInstance',
    'CoUninitialize',
    'CoTaskMemFree',
    'lstrlenW',
  ]
  const functions = new Map<bigint, unknown>([
    [1n, () => 0],
    [2n, output(100n)],
    [3n, uninitialize],
    [4n, free],
    [5n, () => file.length],
    [102n, release],
    [103n, () => result],
    [109n, options],
    [
      110n,
      (_: bigint, out: Buffer) => {
        out.writeUInt32LE(0x80000001)
        return 0
      },
    ],
    [115n, filename],
    [117n, () => 0],
    [120n, output(200n)],
    [122n, () => 0],
    [202n, release],
    [205n, output(pathAddress)],
  ])
  const lib = {
    getSymbol: (name: string) => BigInt(symbols.indexOf(name) + 1),
    toFunction: (address: bigint) => functions.get(address),
  }
  const ffi = {
    dlopen: () => ({ lib }),
    getUint64: (address: bigint, offset: number) =>
      address + BigInt(offset / 8),
    toString: () => file,
    toBuffer: (address: bigint, length: number) => {
      expect(address).toBe(300n)
      expect(length).toBe(file.length * 2)
      return Buffer.from(file, 'utf16le')
    },
  }
  return { ffi, file, release, free, uninitialize, options, filename }
}

it.each(['images.csv', undefined])(
  'selects a Windows destination for %s and releases its handles',
  csv => {
    const test = winFixture()
    expect(windowsDialog(test.ffi, csv)).toBe(test.file)
    expect(test.options).toHaveBeenCalledWith(
      100n,
      csv ? 0x80000041 : 0x80000061,
    )
    if (csv) {
      expect(test.filename).toHaveBeenCalledWith(
        100n,
        Buffer.from(csv + '\0', 'utf16le'),
      )
    } else {
      expect(test.filename).not.toHaveBeenCalled()
    }
    expect(test.free).toHaveBeenCalledWith(300n)
    expect(test.release.mock.calls).toEqual([[200n], [100n]])
    expect(test.uninitialize).toHaveBeenCalledOnce()
  },
)

it('distinguishes Windows cancellation from failure and releases the dialog on both', () => {
  const cancel = winFixture(0x800704c7 | 0)
  const error = winFixture(-1)
  expect(windowsDialog(cancel.ffi)).toBeUndefined()
  expect(() => windowsDialog(error.ffi)).toThrow('Windows file dialog failed')
  for (const test of [cancel, error]) {
    expect(test.release.mock.calls).toEqual([[100n]])
    expect(test.free).not.toHaveBeenCalled()
    expect(test.uninitialize).toHaveBeenCalledOnce()
  }
})

it('handles an aborted picker process without masking unrelated failures', async () => {
  const renderer = desktop()
  run.mockImplementation(
    async (_, __, { signal }: { signal: AbortSignal }) =>
      await new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      }),
  )
  const pending = pickDestination(renderer)
  renderer.emit('destroy')
  await expect(pending).resolves.toBeUndefined()
  expect(renderer.listenerCount('destroy')).toBe(0)
})

it('releases Windows dialog handles when COM does not return a path', () => {
  const fixture = winFixture(0, 0n)
  expect(() => windowsDialog(fixture.ffi)).toThrow(
    'Missing Windows dialog result',
  )
  expect(fixture.release.mock.calls).toEqual([[200n], [100n]])
  expect(fixture.uninitialize).toHaveBeenCalledOnce()
})

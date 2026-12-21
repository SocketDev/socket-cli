import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

import { withNativeUi } from '../../../../src/sea/native-ui.mts'
import {
  cleanupBundledTool,
  getBundledTool,
  getEmbeddedVfsPath,
} from '../../../../src/sea/runtime.mts'

vi.mock('../../../../src/sea/runtime.mts', () => ({
  cleanupBundledTool: vi.fn(),
  getBundledTool: vi.fn(),
  getEmbeddedVfsPath: vi.fn(),
}))
vi.mock('../../../../src/utils/meow-with-subcommands.mts', () => ({
  getLastSeenCommand: () => 'socket scan setup',
  getReportHeaderDetails: vi.fn(
    command =>
      command && {
        animate: false,
        details: [command, 'cwd: fixture'],
      },
  ),
}))

afterEach(() => {
  vi.unstubAllEnvs()
})

it('shares a native UI load and retries extraction after it fails', async () => {
  const extract = vi.mocked(getBundledTool)
  extract.mockRejectedValueOnce(new Error('first extraction failed'))
  extract.mockRejectedValueOnce(new Error('second extraction failed'))
  const use = vi.fn()

  const loads = [withNativeUi(use), withNativeUi(use)]
  await Promise.all(
    loads.map(load => expect(load).rejects.toThrow('first extraction failed')),
  )
  expect(extract).toHaveBeenCalledTimes(1)

  await expect(withNativeUi(use)).rejects.toThrow('second extraction failed')
  expect(extract).toHaveBeenCalledTimes(2)
  expect(use).not.toHaveBeenCalled()
})

it('cleans up a failed native import, then reuses the initialized UI', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'socket-native-ui-'))
  onTestFinished(() => rm(directory, { force: true, recursive: true }))
  const library = path.join(directory, 'opentui')
  const entrypoint = path.join(directory, 'prompt.mjs')
  const extract = vi
    .mocked(getBundledTool)
    .mockReset()
    .mockResolvedValue(library)
  vi.mocked(getEmbeddedVfsPath).mockReturnValue(entrypoint)
  vi.stubEnv('OPENTUI_LIB_PATH', undefined)

  await expect(withNativeUi(vi.fn())).rejects.toThrow()
  expect(cleanupBundledTool).toHaveBeenCalledWith(library)
  expect(process.env['OPENTUI_LIB_PATH']).toBeUndefined()

  await writeFile(
    entrypoint,
    `export let report
export function openNativePromptLibrary(path, command, getHeader) {
  report = {
    path, command: command(), env: process.env.OPENTUI_LIB_PATH,
    header: getHeader(command()), absentHeader: getHeader(''),
  }
}
export function closeNativePromptLibrary() {
  report.closed = true
}`,
  )
  vi.stubEnv('OPENTUI_LIB_PATH', 'previous')
  const previousExitListeners = process.listeners('exit')
  const use = async (ui: unknown) => {
    expect(ui).toMatchObject({
      report: {
        path: library,
        command: 'socket scan setup',
        env: library,
        header: { details: 'socket scan setup\ncwd: fixture', animate: false },
        absentHeader: undefined,
      },
    })
    return ui
  }
  const [first, second] = await Promise.all([
    withNativeUi(use),
    withNativeUi(use),
  ])
  expect(first).toBe(second)
  expect(extract).toHaveBeenCalledTimes(2)
  expect(process.env['OPENTUI_LIB_PATH']).toBe('previous')

  const close = process
    .listeners('exit')
    .find(fn => !previousExitListeners.includes(fn))
  expect(close).toBeDefined()
  process.off('exit', close!)
  close!(0)
  expect(first).toMatchObject({ report: { closed: true } })
  expect(existsSync(directory)).toBe(false)
})

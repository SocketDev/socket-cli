import { isBuiltin } from 'node:module'
import { PassThrough } from 'node:stream'

import { expect, it, vi } from 'vitest'

import {
  leftClick,
  testFrames,
} from '../../../../../scripts/test/termless/renderer.mts'
import { checkCopyFeedback } from '../../../../lib/termless/copy-feedback.mts'

const copyProcess = vi.hoisted(() => ({ execFile: vi.fn() }))

vi.mock(import('node:child_process'), async loadActual => {
  const actual = await loadActual()
  copyProcess.execFile.mockImplementation(actual.execFile)
  return { ...actual, execFile: copyProcess.execFile }
})

it.skipIf(!isBuiltin('node:ffi'))(
  'preserves header styles across color and bold resets',
  async () => {
    const { styledHeader } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const { RGBA, TextAttributes } = await import('@opentui/core')
    const { chunks } = styledHeader(
      '\x1b[38;2;17;34;51m\x1b[48;2;4;8;12m\x1b[1mcommand\x1b[39m\x1b[22m detail\x1b[49m plain\x1b[31m red\x1b[90m dim\x1b[0m reset',
    )

    expect(chunks.map(chunk => chunk.text)).toEqual([
      'command',
      ' detail',
      ' plain',
      ' red',
      ' dim',
      ' reset',
    ])
    expect(chunks[0]).toMatchObject({
      attributes: TextAttributes.BOLD,
      fg: RGBA.fromInts(17, 34, 51),
      bg: RGBA.fromInts(4, 8, 12),
    })
    expect(chunks[1]).toMatchObject({
      attributes: 0,
      bg: RGBA.fromInts(4, 8, 12),
    })
    expect(chunks[1]?.fg).toBeUndefined()
    expect(chunks[2]?.bg).toBeUndefined()
    expect(chunks[3]?.fg).toEqual(RGBA.fromIndex(1))
    expect(chunks[4]?.fg).toEqual(RGBA.fromIndex(8))
    expect(chunks[5]?.fg).toBeUndefined()
  },
)

it.skipIf(!isBuiltin('node:ffi')).each([true, false])(
  'shows clipboard confirmation based on OSC 52 success (%s)',
  async copied => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { helpDetails } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      width: 84,
      height: 20,
      useMouse: true,
    })
    const { renderer } = test
    const clipboard = vi
      .spyOn(renderer, 'copyToClipboardOSC52')
      .mockReturnValue(copied)
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const command = 'socket scan'
      const label = helpDetails(
        renderer,
        `${command} · cwd: fixture`,
        command,
        false,
        panel,
      )
      panel.add(label)
      await test.renderOnce()
      await test.mockMouse.click(
        label.x + command.length + 2,
        label.y,
        ...leftClick,
      )
      expect(clipboard).not.toHaveBeenCalled()
      await test.mockMouse.click(label.x + 2, label.y, ...leftClick)
      await test.renderOnce()
      expect(clipboard).toHaveBeenCalledExactlyOnceWith(command)
      expect(test.captureCharFrame()).toContain(
        copied ? 'Copied!' : 'Copy failed',
      )
    } finally {
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'restores the command after copying and clears the hover when the pointer leaves',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { helpDetails } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      height: 20,
      useMouse: true,
      width: 84,
    })
    const { renderer } = test
    const pointer = vi.spyOn(renderer, 'setMousePointer')
    const clipboard = vi
      .spyOn(renderer, 'copyToClipboardOSC52')
      .mockReturnValue(true)
    const modifiers =
      process.platform === 'darwin' ? { alt: true } : { ctrl: true }
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const command = 'socket scan'
      const label = helpDetails(
        renderer,
        `${command} · cwd: fixture`,
        command,
        false,
        panel,
      )
      panel.add(label)
      await test.renderOnce()
      await test.mockMouse.moveTo(label.x + 2, label.y, { modifiers })
      expect(pointer).toHaveBeenLastCalledWith('pointer')
      await test.mockMouse.moveTo(label.x + command.length + 2, label.y, {
        modifiers,
      })
      expect(pointer).toHaveBeenLastCalledWith('default')
      await checkCopyFeedback(
        test,
        label.x + 2,
        label.y,
        modifiers,
        'Copied!',
        command,
      )
      expect(clipboard).toHaveBeenCalledExactlyOnceWith(command)
      panel.visible = false
      await test.renderOnce()
      expect(test.captureCharFrame()).not.toContain(command)
    } finally {
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'decorates the hovered command and clears the decoration on terminal blur',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { helpDetails } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      height: 20,
      useMouse: true,
      width: 84,
    })
    const { renderer } = test
    const pointer = vi.spyOn(renderer, 'setMousePointer')
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const command = 'socket scan'
      const label = helpDetails(
        renderer,
        `${command} · cwd: fixture`,
        command,
        false,
        panel,
      )
      panel.add(label)
      await test.renderOnce()
      await test.mockMouse.moveTo(label.x + 1, label.y)

      expect(pointer).toHaveBeenLastCalledWith('pointer')
      renderer.emit('frame')
      renderer.emit('blur')
      expect(pointer).toHaveBeenLastCalledWith('default')
      renderer.emit('frame')
      await test.mockMouse.moveTo(label.x + 2, label.y)
      expect(pointer).toHaveBeenLastCalledWith('pointer')
      test.resize(5, 20)
      write.mockClear()
      await test.renderOnce()
      expect(write).not.toHaveBeenCalledWith(
        expect.stringContaining('\x1b[4:4m'),
      )
    } finally {
      write.mockRestore()
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi')).each([true, false])(
  'uses the local clipboard first and falls back to OSC 52 after a failed copy (%s)',
  async succeeds => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { helpDetails } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      height: 20,
      useMouse: true,
      width: 84,
    })
    const { renderer } = test
    const terminalCopy = vi
      .spyOn(renderer, 'copyToClipboardOSC52')
      .mockReturnValue(true)
    const stdin = new PassThrough()
    copyProcess.execFile.mockImplementationOnce(
      (
        _path: string,
        _options: unknown,
        callback: (error: Error | null) => void,
      ) => {
        queueMicrotask(() =>
          callback(succeeds ? null : new Error('copy failed')),
        )
        return { stdin }
      },
    )
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const command = 'socket scan'
      const label = helpDetails(
        renderer,
        `${command} · cwd: fixture`,
        command,
        true,
        panel,
      )
      panel.add(label)
      await test.renderOnce()
      await test.mockMouse.click(label.x + 2, label.y, 0, {
        delayMs: 0,
        modifiers:
          process.platform === 'darwin' ? { alt: true } : { ctrl: true },
      })
      await test.renderOnce()
      expect(copyProcess.execFile).toHaveBeenLastCalledWith(
        '/usr/bin/pbcopy',
        { timeout: 1500 },
        expect.any(Function),
      )
      expect(stdin.read()?.toString()).toBe(command)
      if (succeeds) {
        expect(terminalCopy).not.toHaveBeenCalled()
      } else {
        expect(terminalCopy).toHaveBeenCalledExactlyOnceWith(command)
      }
      expect(test.captureCharFrame()).toContain('Copied!')
    } finally {
      stdin.destroy()
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi') || process.platform !== 'darwin')(
  'uses the detected iTerm refresh rate and stops the logo timer on close',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { addHelpBlockLogo } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      height: 20,
      width: 84,
    })
    const { renderer } = test
    const interval = vi.spyOn(globalThis, 'setInterval')
    const cancel = vi.spyOn(globalThis, 'clearInterval')
    copyProcess.execFile.mockImplementation(
      (
        file: string,
        _args: string[],
        _options: unknown,
        callback: (error: null, stdout: string) => void,
      ) => {
        const outputs: Record<string, string> = {
          '/usr/sbin/system_profiler':
            '{"_spdisplays_resolution":"Fixture @ 60Hz"}',
          '/usr/bin/pmset': 'lowpowermode 1',
        }
        queueMicrotask(() => callback(null, outputs[file] ?? ''))
        return { unref() {} }
      },
    )
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      panel.visible = false
      addHelpBlockLogo(
        renderer,
        panel,
        'socket scan · cwd: fixture',
        'socket scan',
        false,
        { env: { TERM_PROGRAM: 'iTerm.app' } },
      )
      await vi.waitFor(() =>
        expect(interval).toHaveBeenCalledWith(expect.any(Function), 1000 / 30),
      )
      const timerIndex = interval.mock.calls.findIndex(
        ([, delay]) => delay === 1000 / 30,
      )
      await test.dispose()
      expect(cancel).toHaveBeenCalledWith(
        interval.mock.results[timerIndex]?.value,
      )
    } finally {
      cancel.mockRestore()
      interval.mockRestore()
      copyProcess.execFile.mockImplementation(
        (
          await vi.importActual<typeof import('node:child_process')>(
            'node:child_process',
          )
        ).execFile,
      )
      if (!renderer.isDestroyed) {
        await test.dispose()
      }
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'ignores a clipboard failure after the help panel has closed',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { helpDetails } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({
      ...testFrames,
      height: 20,
      width: 84,
      useMouse: true,
    })
    const { renderer } = test
    const terminalCopy = vi.spyOn(renderer, 'copyToClipboardOSC52')
    const stdin = new PassThrough()
    let completeCopy: ((error: Error) => void) | undefined
    copyProcess.execFile.mockImplementationOnce((_file, _options, callback) => {
      completeCopy = callback
      return { stdin }
    })
    try {
      const panel = new BoxRenderable(renderer.root.ctx, { height: '100%' })
      renderer.root.add(panel)
      const command = 'socket scan'
      const label = helpDetails(
        renderer,
        `${command} · cwd: fixture`,
        command,
        true,
        panel,
      )
      panel.add(label)
      await test.renderOnce()

      const click = test.mockMouse.click(label.x + 2, label.y, 0, {
        delayMs: 0,
        modifiers:
          process.platform === 'darwin' ? { alt: true } : { ctrl: true },
      })
      await test.waitFor(() => typeof completeCopy === 'function')
      await test.dispose()
      completeCopy?.(new Error('clipboard no longer available'))
      await click
      expect(terminalCopy).not.toHaveBeenCalled()
    } finally {
      stdin.destroy()
      terminalCopy.mockRestore()
      if (!renderer.isDestroyed) {
        await test.dispose()
      }
    }
  },
)

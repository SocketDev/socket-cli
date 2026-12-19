import { isBuiltin } from 'node:module'
import { PassThrough } from 'node:stream'

import { expect, it, vi } from 'vitest'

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
      await test.mockMouse.click(label.x + 2, label.y)
      expect(clipboard).not.toHaveBeenCalled()
      await test.mockMouse.moveTo(label.x + 2, label.y)
      await test.mockMouse.click(label.x + 2, label.y, 0, {
        modifiers:
          process.platform === 'darwin' ? { alt: true } : { ctrl: true },
      })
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
    const { copyFeedbackMs } = await import(
      '../../../../../src/utils/terminal/header/art.mts'
    )
    const test = await createTestRenderer({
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
      await test.mockMouse.click(label.x + 2, label.y, 0, { modifiers })
      await test.renderOnce()
      expect(clipboard).toHaveBeenCalledExactlyOnceWith(command)
      expect(test.captureCharFrame()).toContain('Copied!')
      await vi.waitFor(
        async () => {
          await test.renderOnce()
          expect(test.captureCharFrame()).toContain(command)
          expect(test.captureCharFrame()).not.toContain('Copied!')
        },
        { timeout: copyFeedbackMs + 1000 },
      )
      panel.visible = false
      await test.renderOnce()
      expect(test.captureCharFrame()).not.toContain(command)
    } finally {
      await test.dispose()
    }
  },
)

it.skipIf(!isBuiltin('node:ffi'))(
  'decorates the hovered command after a terminal modifier event and clears the decoration on release',
  async () => {
    const { createTestRenderer } = await import('@opentui/core/testing')
    const { BoxRenderable } = await import('@opentui/core')
    const { helpDetails } = await import(
      '../../../../../src/sea/help/header.mts'
    )
    const test = await createTestRenderer({
      height: 20,
      useKittyKeyboard: { events: true, allKeysAsEscapes: true },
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
      const code = process.platform === 'darwin' ? 57444 : 57442
      renderer.stdin.emit('data', Buffer.from(`\x1b[${code};1:1u`))
      expect(pointer).toHaveBeenLastCalledWith('pointer')
      renderer.emit('frame')
      renderer.stdin.emit('data', Buffer.from(`\x1b[${code};1:3u`))
      expect(pointer).toHaveBeenLastCalledWith('default')
      renderer.emit('frame')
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

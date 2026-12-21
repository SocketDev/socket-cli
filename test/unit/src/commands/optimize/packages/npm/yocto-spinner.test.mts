/**
 * @file Tests for yocto-spinner NPM package override.
 */

import path from 'node:path'
import { WriteStream } from 'node:tty'

import { describe, expect, it, vi } from 'vitest'

import { setupNpmPackageTest } from '../../../../../../utils/npm-package.mts'

const {
  eco,
  module: yoctoSpinner,
  pkgPath,
  skip,
  sockRegPkgName,
} = setupNpmPackageTest(import.meta.url)

describe(`${eco} > ${sockRegPkgName}`, { skip }, () => {
  it('clears wrapped TTY output, advances frames and restores the cursor', () => {
    vi.stubEnv('CI', undefined)
    vi.stubEnv('TERM', 'xterm-256color')
    vi.useFakeTimers()
    const stream = {
      columns: 6,
      isTTY: true,
      write: vi.fn(),
      cursorTo: vi.fn(),
      moveCursor: vi.fn(),
      clearLine: vi.fn(),
    }
    const spinner = yoctoSpinner({
      color: [12, 34, 56],
      spinner: { frames: ['a', 'b'], interval: 20 },
      stream,
      text: 'wrapped text',
    })

    try {
      spinner.indent(2).start()
      expect(stream.write.mock.calls[0]).toEqual(['\x1b[?25l'])
      expect(stream.write).toHaveBeenCalledWith(
        '  \x1b[38;2;12;34;56ma\x1b[39m wrapped text',
      )
      vi.advanceTimersByTime(20)
      expect(stream.moveCursor).toHaveBeenCalledWith(0, -1)
      expect(stream.write).toHaveBeenCalledWith(
        '  \x1b[38;2;12;34;56mb\x1b[39m wrapped text',
      )

      spinner.dedent(1).stop('done')
      expect(stream.write).toHaveBeenCalledWith('\x1b[?25h')
      expect(stream.write).toHaveBeenLastCalledWith(' done\n')
      const calls = stream.write.mock.calls.length
      vi.advanceTimersByTime(40)
      expect(stream.write).toHaveBeenCalledTimes(calls)
    } finally {
      spinner.stop()
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })

  it('rejects an invalid RGB tuple and supports explicit symbol output', () => {
    expect(() => yoctoSpinner({ color: [256, 0, 0] })).toThrow('RGB color')
    const stream = { isTTY: false, write: vi.fn() }
    const spinner = yoctoSpinner({
      stream,
      spinner: { frames: [], interval: 20 },
    })
    spinner.indent().resetIndent().start('status').info('complete')
    expect(stream.write).toHaveBeenNthCalledWith(1, 'status\n')
    expect(stream.write).toHaveBeenLastCalledWith(
      expect.stringMatching(/\S {2}complete\n$/u),
    )
    expect(spinner.isSpinning).toBe(false)
  })

  it('uses a caller-supplied default spinner for later instances', () => {
    const { spinners } = yoctoSpinner().constructor
    const descriptor = Object.getOwnPropertyDescriptor(spinners, 'default')!
    const custom = { frames: ['x'], interval: 20 }
    try {
      spinners.default = custom
      expect(yoctoSpinner().spinner).toBe(custom)
    } finally {
      Object.defineProperty(spinners, 'default', descriptor)
    }
  })

  it('should create spinner instance', () => {
    const spinner = yoctoSpinner()

    expect(spinner).toBeDefined()
    expect(typeof spinner.start).toBe('function')
    expect(typeof spinner.stop).toBe('function')
    expect(typeof spinner.success).toBe('function')
    expect(typeof spinner.error).toBe('function')
    expect(typeof spinner.warning).toBe('function')
  })

  it('should accept text option', () => {
    const spinner = yoctoSpinner({ text: 'Loading' })

    expect(spinner).toBeDefined()
    expect(spinner.text).toBe('Loading')
  })

  it('should start and stop spinner', () => {
    const spinner = yoctoSpinner({ text: 'Loading' })

    spinner.start()
    expect(spinner.isSpinning).toBe(true)

    spinner.stop()
    expect(spinner.isSpinning).toBe(false)
  })

  it('should support success state', () => {
    const spinner = yoctoSpinner({ text: 'Loading' })

    spinner.start()
    const result = spinner.success('Done')

    expect(result).toBe(spinner)
    expect(spinner.isSpinning).toBe(false)
  })

  it('should support error state', () => {
    const spinner = yoctoSpinner({ text: 'Loading' })

    spinner.start()
    const result = spinner.error('Failed')

    expect(result).toBe(spinner)
    expect(spinner.isSpinning).toBe(false)
  })

  it('should support warning state', () => {
    const spinner = yoctoSpinner({ text: 'Loading' })

    spinner.start()
    const result = spinner.warning('Warning')

    expect(result).toBe(spinner)
    expect(spinner.isSpinning).toBe(false)
  })

  it('should allow text updates', () => {
    const spinner = yoctoSpinner({ text: 'Loading' })

    spinner.start()
    expect(spinner.text).toBe('Loading')

    spinner.text = 'Updated'
    expect(spinner.text).toBe('Updated')

    spinner.stop()
  })

  it('should support custom spinner frames', () => {
    const customFrames = ['◐', '◓', '◑', '◒']
    const spinner = yoctoSpinner({
      text: 'Loading',
      spinner: {
        frames: customFrames,
        interval: 100,
      },
    })

    expect(spinner).toBeDefined()
    spinner.start()
    spinner.stop()
  })

  it('should clear spinner output', () => {
    const spinner = yoctoSpinner({ text: 'Loading' })

    spinner.start()
    const result = spinner.clear()

    expect(result).toBe(spinner)
    spinner.stop()
  })

  it('advances frames at the interval and suppresses callback-triggered rendering', () => {
    const createSpinner = require(path.join(pkgPath, 'index.cjs'))
    const writes: string[] = []
    const onFrameUpdate = vi.fn(() => {
      spinner.text = 'callback text'
    })
    const onRenderFrame = vi.fn(
      (frame: string, text: string) => `${frame}:${text}`,
    )
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const spinner = createSpinner({
      onFrameUpdate,
      onRenderFrame,
      spinner: { frames: ['first', 'second'], interval: 100 },
      stream: { isTTY: false, write: (text: string) => writes.push(text) },
      text: 'initial',
    })
    try {
      spinner.start()
      expect(writes).toStrictEqual(['first:callback text\n'])
      expect(onFrameUpdate).toHaveBeenCalledTimes(1)
      clock.mockReturnValue(1099)
      spinner.text = 'manual text'
      expect(onFrameUpdate).toHaveBeenCalledTimes(1)
      expect(writes.at(-1)).toBe('first:manual text\n')
      clock.mockReturnValue(1100)
      spinner.text = 'next text'
      expect(onFrameUpdate).toHaveBeenCalledTimes(2)
      expect(onRenderFrame).toHaveBeenCalledTimes(3)
      expect(writes.at(-1)).toBe('second:callback text\n')
      spinner.stop()
      spinner.text = 'stopped text'
      expect(onRenderFrame).toHaveBeenCalledTimes(3)
    } finally {
      spinner.stop()
      clock.mockRestore()
    }
  })
})

function loadCjsSpinner() {
  const entry = require.resolve(path.join(pkgPath, 'index.cjs'))
  delete require.cache[entry]
  return require(entry)
}

describe(`${eco} > ${sockRegPkgName} terminal compatibility`, { skip }, () => {
  it.each([
    [{ WT_SESSION: 'fixture' }, '⠋'],
    [{ TERM_PROGRAM: 'vscode' }, '⠋'],
    [{ TERM: 'dumb' }, '-'],
  ] as const)(
    'selects Windows terminal frames for the detected capabilities (%#)',
    (env, frame) => {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
      Object.defineProperty(process, 'platform', {
        ...platform,
        value: 'win32',
      })
      for (const name of [
        'WT_SESSION',
        'TERM',
        'TERM_PROGRAM',
        'TERMINUS_SUBLIME',
        'ConEmuTask',
        'TERMINAL_EMULATOR',
      ]) {
        vi.stubEnv(name, undefined)
      }
      for (const [name, value] of Object.entries(env)) {
        vi.stubEnv(name, value)
      }
      try {
        const spinner = loadCjsSpinner()({
          stream: { isTTY: false, write: vi.fn() },
        })
        expect(spinner.spinner.frames[0]).toBe(frame)
      } finally {
        Object.defineProperty(process, 'platform', platform)
        vi.unstubAllEnvs()
      }
    },
  )

  it('reopens outer foreground and bold colors after embedded resets', () => {
    const colors = vi
      .spyOn(WriteStream.prototype, 'hasColors')
      .mockReturnValue(true)
    try {
      const create = loadCjsSpinner()
      const stream = { isTTY: false, write: vi.fn() }
      const text = 'working'
      create({
        color: 'cyan',
        spinner: { frames: ['a'], interval: 60 },
        stream,
        text,
      })
        .start()
        .stop()
      expect(stream.write).toHaveBeenCalledWith('\x1b[36ma\x1b[39m working\n')
      create({
        color: 'cyan',
        spinner: { frames: ['a\x1b[39mb'], interval: 60 },
        stream,
        text,
      })
        .start()
        .stop()
      expect(stream.write).toHaveBeenCalledWith(
        '\x1b[36ma\x1b[36mb\x1b[39m working\n',
      )
      create({
        color: 'bold',
        spinner: { frames: ['a\x1b[22mb'], interval: 60 },
        stream,
        text,
      })
        .start()
        .stop()
      expect(stream.write).toHaveBeenCalledWith(
        '\x1b[1ma\x1b[22m\x1b[1mb\x1b[22m working\n',
      )
    } finally {
      colors.mockRestore()
    }
  })

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('stops a running spinner on %s', (signal, code) => {
    const old = process.listeners(signal)
    const spinner = loadCjsSpinner()({
      stream: { isTTY: false, write: vi.fn() },
      text: 'working',
    })
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(vi.fn<() => never>())
    try {
      spinner.start()
      const handler = process
        .listeners(signal)
        .find(listener => !old.includes(listener))
      expect(handler).toBeDefined()
      handler?.(signal)
      expect(exit).toHaveBeenCalledExactlyOnceWith(code)
      expect(spinner.isSpinning).toBe(false)
      expect(process.listeners(signal)).toEqual(old)
    } finally {
      spinner.stop()
      exit.mockRestore()
    }
  })
})

it.skipIf(skip)(
  'keeps a running spinner active when its style or text changes',
  () => {
    const create = loadCjsSpinner()
    const stream = { isTTY: false, write: vi.fn() }
    const spinner = create({ stream, text: 'initial' })
    const preset = { frames: ['next'], interval: 100 }
    const style = 'yellow'
    try {
      spinner.start()
      spinner.color = style
      spinner.spinner = preset
      expect(spinner.color).toBe(style)
      expect(spinner.spinner).toBe(preset)
      expect(spinner.start('updated')).toBe(spinner)
      expect(spinner.text).toBe('updated')
      spinner.stop()
      spinner.start()
      expect(stream.write).toHaveBeenLastCalledWith(
        expect.stringContaining('next'),
      )
    } finally {
      spinner.stop()
    }
  },
)

it.skipIf(skip)(
  'allows a subclass text callback to write back without recursive calls',
  () => {
    const spinner = loadCjsSpinner()({
      stream: { isTTY: false, write: vi.fn() },
      text: 'initial',
    })
    const update = vi.fn((value: string) => {
      spinner.text = '[' + value + ']'
    })
    spinner._textMethod = update
    try {
      expect(spinner.text).toBe(update)
      spinner.text = 'second'
      expect(update).toHaveBeenCalledExactlyOnceWith('second')
    } finally {
      spinner._textMethod = undefined
    }
    expect(spinner.text).toBe('[second]')
  },
)

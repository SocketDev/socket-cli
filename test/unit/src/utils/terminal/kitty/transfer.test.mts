import { EventEmitter, once } from 'node:events'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { expect, it, vi } from 'vitest'

import {
  getHelpLogo,
  releaseInlineImages,
} from '../../../../../../src/utils/terminal/header/render.mts'
import {
  supportsLocalImages,
  transferSheet,
} from '../../../../../../src/utils/terminal/kitty/transfer.mts'

vi.mock(
  import('../../../../../../src/utils/terminal/session.mts'),
  async original => ({
    ...(await original()),
    isMac: true,
  }),
)

const shareImage = vi.hoisted(() => vi.fn())
vi.mock('../../../../../../src/utils/terminal/kitty/memory.mts', () => ({
  shareImage,
}))

const local = { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.7.10' }

it('keeps file transfers local to supported iTerm sessions', () => {
  expect(supportsLocalImages(local)).toBe(true)
  for (const env of [
    { TERM_PROGRAM_VERSION: '3.7.9' },
    { TERM_PROGRAM: 'other' },
    { SSH_TTY: '/dev/pts/1' },
    { SSH_CONNECTION: 'remote' },
    { TMUX: 'session' },
    { STY: 'screen' },
  ]) {
    expect(supportsLocalImages({ ...local, ...env })).toBe(false)
  }
})

it.each(['OK', 'error', 'timeout', 'exit'])(
  'handles a temporary image transfer with %s',
  async result => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const renderer = Object.assign(new EventEmitter(), {
        isDestroyed: false,
        prependInputHandler: vi.fn<(input: (s: string) => boolean) => void>(),
        removeInputHandler: vi.fn(),
      })
      const output = new PassThrough()
      const graphics = getHelpLogo()
      const enable = vi.spyOn(graphics, 'useSharedLights')
      const data: string[] = []
      output.on('data', bytes => data.push(String(bytes)))
      const sent = once(output, 'data')
      const done = transferSheet(renderer, graphics, local, output)
      await sent
      const command = data[0]!
      expect(command).toContain('a=t,f=100,t=t,')
      const file = Buffer.from(
        command.split(';')[1]!.slice(0, -2),
        'base64',
      ).toString()
      expect(file).toContain('tty-graphics-protocol')
      expect((await fs.readFile(file)).equals(graphics.sheet)).toBe(true)
      if (process.platform !== 'win32') {
        expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
      }
      // Simulate iTerm unlinking the image before it replies.
      if (result === 'OK') {
        await fs.unlink(file)
      }
      const reply = renderer.prependInputHandler.mock.calls[0]![0]
      expect(reply('\x1b_Gi=0;OK\x1b\\')).toBe(false)
      if (result === 'timeout') {
        vi.advanceTimersByTime(499)
        expect(data).toHaveLength(1)
        vi.advanceTimersByTime(1)
      } else if (result === 'exit') {
        renderer.isDestroyed = true
        renderer.emit('destroy')
      } else {
        expect(
          reply('\x1b_Gi=' + graphics.sheetId + ';' + result + '\x1b\\'),
        ).toBe(true)
      }
      await done
      releaseInlineImages()
      expect(enable).not.toHaveBeenCalled()
      expect(renderer.removeInputHandler).toHaveBeenCalledWith(reply)
      expect(renderer.listenerCount('destroy')).toBe(0)
      await expect(fs.stat(path.dirname(file))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      if (result === 'error' || result === 'timeout') {
        expect(data.length).toBe(2)
        expect(data[1]!.startsWith('\x1b_Ga=t,f=100,t=d,')).toBe(true)
      } else if (result === 'OK') {
        expect(data[1]).toContain('a=t,f=32,o=z,t=d,')
      } else {
        expect(data.length).toBe(1)
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

it('falls back once when the temporary directory is unavailable', async () => {
  const renderer = Object.assign(new EventEmitter(), {
    isDestroyed: false,
    prependInputHandler: vi.fn(),
    removeInputHandler: vi.fn(),
  })
  const sheet = Buffer.from('sample')
  const read = vi.fn(() => sheet)
  const graphics = {
    sheetId: 7,
    get sheet() {
      return read()
    },
    uploadLocal: vi.fn(),
    upload: vi.fn(() => 'direct'),
  }
  const output = new PassThrough()
  const create = vi
    .spyOn(fs, 'mkdtemp')
    .mockRejectedValueOnce(new Error('EACCES'))
  try {
    await transferSheet(renderer, graphics, local, output)
    expect(create).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledOnce()
    expect(graphics.upload).toHaveBeenCalledExactlyOnceWith(sheet)
    expect(output.read().toString()).toBe('direct')
    expect(renderer.prependInputHandler).not.toHaveBeenCalled()
  } finally {
    create.mockRestore()
  }
})

it.each(['OK', 'error', 'exit'])(
  'releases shared memory after %s',
  async result => {
    const release = vi.fn()
    shareImage.mockReturnValueOnce({ name: '/socket-test', release })
    const renderer = Object.assign(new EventEmitter(), {
      isDestroyed: false,
      prependInputHandler: vi.fn<(input: (s: string) => boolean) => void>(),
      removeInputHandler: vi.fn(),
    })
    const output = new PassThrough()
    const graphics = getHelpLogo()
    const enable = vi.spyOn(graphics, 'useSharedLights')
    const data: string[] = []
    output.on('data', bytes => data.push(String(bytes)))
    const done = transferSheet(renderer, graphics, local, output)
    expect(data[0]).toContain('a=t,f=100,t=s,')
    expect(data[0]).toContain(Buffer.from('/socket-test').toString('base64'))
    expect(release).not.toHaveBeenCalled()
    if (result === 'exit') {
      renderer.isDestroyed = true
      renderer.emit('destroy')
    } else {
      const reply = renderer.prependInputHandler.mock.calls[0]![0]
      expect(
        reply('\x1b_Gi=' + graphics.sheetId + ';' + result + '\x1b\\'),
      ).toBe(true)
    }
    await done
    releaseInlineImages()
    expect(enable).toHaveBeenCalledTimes(result === 'OK' ? 1 : 0)
    expect(release).toHaveBeenCalledOnce()
    expect(renderer.listenerCount('destroy')).toBe(0)
    expect(data).toHaveLength(result === 'error' ? 2 : 1)
    if (result === 'error') {
      expect(data[1]!.startsWith('\x1b_Ga=t,f=100,t=d,')).toBe(true)
    }
  },
)

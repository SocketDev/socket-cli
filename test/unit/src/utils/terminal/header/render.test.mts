import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../../../../../src/constants.mts', () => ({
  default: { socketAppDataPath: '' },
}))
import constants from '../../../../../../src/constants.mts'
import { Spinner } from '../../../../../../src/utils/spinner.mts'
import { headerRow } from '../../../../../../src/utils/terminal/header/art.mts'
import {
  animateHelpHeader,
  clearTerminalHeaderImage,
  renderTerminalHeader,
  trackWorkingHeader,
} from '../../../../../../src/utils/terminal/header/render.mts'
import sprites from '../../../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}

const imagePayload = (output: string) =>
  output
    .split('\x1b_G')
    .slice(1)
    .map(chunk => chunk.slice(chunk.indexOf(';') + 1, chunk.indexOf('\x1b\\')))
    .join('')

const details: [string, string, string] = ['CLI', 'org', 'command']

function stubTerminal(program: string) {
  const writes: string[] = []
  const stderr = {
    bytesWritten: 0,
    columns: 120,
    rows: 24,
    isTTY: true,
    hasColors: () => true,
    write(data: string) {
      this.bytesWritten += Buffer.byteLength(data)
      writes.push(data)
      return true
    },
  }
  const helpWrites: string[] = []
  const stdout = {
    bytesWritten: 0,
    isTTY: true,
    write(text: string) {
      this.bytesWritten += Buffer.byteLength(text)
      helpWrites.push(text)
      return true
    },
  }
  vi.stubEnv('TERM_PROGRAM', program)
  vi.stubEnv('TERM_PROGRAM_VERSION', '3.7.9')
  vi.stubGlobal(
    'process',
    Object.create(process, {
      stderr: { value: stderr },
      stdout: { value: stdout },
    }),
  )
  return { helpWrites, stderr, writes }
}

beforeEach(() => {
  vi.stubEnv('TERM', 'xterm-256color')
  for (const key of ['CI', 'NO_COLOR', 'NO_MOTION', 'TMUX', 'STY']) {
    vi.stubEnv(key, undefined)
  }
})

afterEach(() => {
  clearTerminalHeaderImage()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('plays the inline intro once across CLI invocations sharing settings', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-banner-'))
  const previousDirectory = constants.socketAppDataPath
  try {
    Object.assign(constants, { socketAppDataPath: directory })
    const { writes } = stubTerminal('iTerm.app')
    vi.stubEnv('NO_MOTION', '1')
    expect(imagePayload(renderTerminalHeader(details))).toBe(sprites.dots)
    vi.stubEnv('NO_MOTION', undefined)
    const banner = renderTerminalHeader(details, 'animated')
    expect(imagePayload(banner)).toBe(sprites.sheet)
    const stillId = process.pid * 128
    const sheetId = stillId + 1
    const frame = (index: number) =>
      `p=${sheetId},x=0,y=${index * sprites.height},w=${sprites.width},h=${sprites.height},c=30,C=1,`
    expect(banner).toContain(
      `a=T,f=100,t=d,i=${sheetId},s=${sprites.width},v=${sprites.height},${frame(0)}`,
    )
    const header = trackWorkingHeader(banner)!
    const duration = sprites.introFrames * 33
    expect(header.render('Loading', 700)).toBe(true)
    expect(imagePayload(writes.at(-1)!)).toBe(sprites.dots)
    expect(writes.at(-1)).toContain(`a=p,i=${sheetId},${frame(21)}`)
    expect(header.render('Loading', 730)).toBe(true)
    const paint = writes.at(-1)!
    expect(paint).toContain('\x1b[?2026h')
    expect(paint).toContain(`a=p,i=${sheetId},${frame(22)}`)
    expect(paint).toContain('\x1b[?2026l')
    expect(imagePayload(paint)).toBe('')
    expect(header.render('Loading', duration + 1200)).toBe(true)
    expect(writes.at(-1)).toContain(`a=p,i=${stillId},`)
    expect(writes.at(-1)).toContain(`a=d,d=i,i=${sheetId},`)
    const restingCount = writes.length
    expect(header.render('Loading', duration + 2000)).toBe(true)
    expect(writes).toHaveLength(restingCount)
    expect(header.render('Loading', duration + 4140)).toBe(true)
    expect(writes.at(-1)).toContain(
      `a=p,i=${sheetId},${frame(sprites.introFrames + 3)}`,
    )
    expect(imagePayload(writes.at(-1)!)).toBe('')
    header.stop()
    expect(writes.join('')).toContain(`a=d,d=I,i=${sheetId},`)
    expect(imagePayload(renderTerminalHeader(details))).toBe(sprites.dots)
  } finally {
    Object.assign(constants, { socketAppDataPath: previousDirectory })
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

it('removes the inline graphic before another screen is rendered', () => {
  const { writes } = stubTerminal('iTerm.app')
  vi.stubEnv('NO_MOTION', '1')
  expect(imagePayload(renderTerminalHeader(details))).toBe(sprites.dots)

  clearTerminalHeaderImage()
  expect(writes).toEqual([`\x1b_Ga=d,d=I,i=${process.pid * 128},q=2;\x1b\\`])
  clearTerminalHeaderImage()
  expect(writes).toHaveLength(1)
})

it.each([
  ['success', 'iTerm.app'],
  ['failure', 'iTerm.app'],
  ['abort', 'iTerm.app'],
  ['success', 'xterm'],
] as const)(
  'restores the resting logo after %s in %s',
  (outcome, terminalProgram) => {
    const abort = new AbortController()
    const { stderr, writes } = stubTerminal(terminalProgram)
    vi.useFakeTimers()
    const spinner = new Spinner({
      signal: abort.signal,
      stream: stderr as unknown as NodeJS.WriteStream,
    })
    spinner.workingHeader = trackWorkingHeader(renderTerminalHeader(details))
    spinner.start('Loading')
    const graphical = terminalProgram === 'iTerm.app'
    vi.advanceTimersByTime(560)
    expect(writes[0]).toBe('\r\x1b[KLoading')
    expect(writes.join('')).not.toContain('a=p,')
    vi.advanceTimersByTime(100)
    const activeFrame = writes.at(-1)!
    expect(activeFrame).toContain(graphical ? 'a=p,' : '\x1b[4A')
    const beforeStop = writes.length
    if (outcome === 'abort') {
      abort.abort()
    } else if (outcome === 'failure') {
      spinner.failAndStop('failed')
    } else {
      spinner.successAndStop('done')
    }
    const restingLogo = graphical ? sprites.dots : headerRow(0, true)
    expect(
      writes
        .slice(beforeStop)
        .some(write =>
          graphical
            ? write.includes(`a=p,i=${process.pid * 128},`)
            : write.includes(restingLogo),
        ),
    ).toBe(true)
    const count = writes.length
    vi.advanceTimersByTime(4000)
    expect(writes).toHaveLength(count)
  },
)

const colorsOf = (row: string) =>
  [...row.matchAll(/\[38;2;([\d;]+)m([\u2801-\u28ff ]+)/gu)].flatMap(
    ([, color, cells]) => [...cells!].map(cell => (cell === ' ' ? '' : color)),
  )

it('sweeps the Braille header from the shield to the final t', () => {
  const { writes } = stubTerminal('xterm')
  const header = trackWorkingHeader(renderTerminalHeader(details))!
  const resting = colorsOf(headerRow(0, true))
  for (const [elapsed, left, right] of [
    [800, 0, 6],
    [1120, 10, 17],
    [1520, 24, 27],
  ] as const) {
    expect(header.render('Loading', elapsed)).toBe(true)
    const painted = colorsOf(writes.at(-1)!.split('\x1b[1B')[0]!)
    expect(painted).toHaveLength(resting.length)
    const changed = painted.flatMap((color, i) =>
      color !== resting[i] ? [i] : [],
    )
    expect(changed.length).toBeGreaterThan(0)
    expect(Math.min(...changed)).toBeGreaterThanOrEqual(left)
    expect(Math.max(...changed)).toBeLessThanOrEqual(right)
  }
})

it('does not attach a repaintable header when motion is disabled', () => {
  stubTerminal('iTerm.app')
  vi.stubEnv('NO_MOTION', '1')
  expect(trackWorkingHeader(renderTerminalHeader(details))).toBeUndefined()
})

it('returns to the spinner and frees animation frames when the terminal resizes', () => {
  const { stderr, writes } = stubTerminal('iTerm.app')
  vi.useFakeTimers()
  const spinner = new Spinner({
    stream: stderr as unknown as NodeJS.WriteStream,
  })
  spinner.workingHeader = trackWorkingHeader(renderTerminalHeader(details))
  spinner.start('Loading')
  try {
    vi.advanceTimersByTime(660)
    expect(writes.at(-1)).toContain('a=p,')
    stderr.columns -= 1
    const firstAfterResize = writes.length
    vi.advanceTimersByTime(33)
    const afterResize = writes.slice(firstAfterResize).join('')
    expect(afterResize).toContain(`a=d,d=I,i=${process.pid * 128},`)
    expect(afterResize).toContain('Loading')
    expect(afterResize).not.toContain('a=p,')
    expect(spinner.workingHeader).toBeUndefined()
  } finally {
    spinner.stop()
  }
})

it.each(['iTerm.app', 'xterm'])(
  'prints help during the animation and leaves a resting text logo in %s',
  async program => {
    const { helpWrites, stderr, writes } = stubTerminal(program)
    stderr.rows = 8
    vi.useFakeTimers()
    const banner = renderTerminalHeader(details, 'help')
    expect(banner).toContain(headerRow(0, true))
    expect(banner).not.toContain('\x1b_G')

    const help = '\nUsage\nFirst line\nSecond line\nRemaining help\n'
    const animation = animateHelpHeader(banner, help)
    expect(helpWrites.join('')).toBe('\nUsage\nFirst line\nSecond line\n')
    await vi.advanceTimersByTimeAsync(130)
    expect(writes.join('')).toContain('\x1b[7A')
    expect(helpWrites.join('')).not.toContain('Remaining help')
    await vi.runAllTimersAsync()
    expect(await animation).toBe(true)
    expect(writes.at(-1)).toContain(headerRow(0, true))
    expect(helpWrites.join('')).toBe(help + '\n')
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('skips help animation when motion is disabled', async () => {
  const { helpWrites, writes } = stubTerminal('xterm')
  vi.stubEnv('NO_MOTION', '1')
  const banner = renderTerminalHeader(details, 'help')
  expect(await animateHelpHeader(banner, 'Usage\n')).toBe(false)
  expect(writes).toEqual([])
  expect(helpWrites).toEqual([])
})

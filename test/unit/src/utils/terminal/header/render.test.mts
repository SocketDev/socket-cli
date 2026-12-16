import { inflateSync } from 'node:zlib'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Spinner } from '../../../../../../src/utils/spinner.mts'
import {
  headerImageColumns,
  headerLayers,
  headerRow,
  spriteCrop,
} from '../../../../../../src/utils/terminal/header/art.mts'
import { terminalFps } from '../../../../../../src/utils/terminal/header/cadence.mts'
import {
  animateHelpHeader,
  clearTerminalHeaderImage,
  getHelpLogo,
  headerVersionLines,
  renderTerminalHeader,
  sheetForRate,
  trackWorkingHeader,
} from '../../../../../../src/utils/terminal/header/render.mts'
import sprites from '../../../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}
import { helpPalette } from '../../../../../../src/utils/terminal/help/palette.mts'

// The fake clock must not drive real macOS subprocesses.
vi.mock(
  import('../../../../../../src/utils/terminal/header/cadence.mts'),
  async original => ({
    ...(await original()),
    detectTerminalFps: async () => 60,
  }),
)

const shareImage = vi.hoisted(() => vi.fn())
vi.mock('../../../../../../src/utils/terminal/kitty/memory.mts', () => ({
  shareImage,
}))
vi.mock(
  import('../../../../../../src/utils/terminal/session.mts'),
  async original => ({
    ...(await original()),
    isMac: true,
  }),
)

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

it.each([
  { names: [], expected: 'CLI' },
  { names: ['--config'], expected: 'CLI │ override: [--config]' },
  {
    names: ['SOCKET_CLI_CONFIG', 'SOCKET_CLI_NO_API_TOKEN'],
    expected: 'CLI │ overrides: [SOCKET_CLI_CONFIG], [SOCKET_CLI_NO_API_TOKEN]',
  },
  {
    names: ['--config', 'SOCKET_CLI_CONFIG', 'SOCKET_CLI_NO_API_TOKEN'],
    expected:
      'CLI │ overrides: [--config], [SOCKET_CLI_CONFIG], [SOCKET_CLI_NO_API_TOKEN]',
  },
])(
  'labels and colors the override names in $expected',
  ({ expected, names }) => {
    stubTerminal('xterm')
    expect(headerVersionLines('CLI', names, name => `[${name}]`, '│')).toEqual([
      expected,
    ])
  },
)

it('keeps the override intact and repaints above a fourth metadata row', () => {
  const { stderr, writes } = stubTerminal('xterm')
  const version = 'CLI: v2.1.1'
  const override = 'SOCKET_CLI_NO_API_TOKEN'
  expect(headerVersionLines(version, [override], String, '│')).toEqual([
    `${version} │ override: ${override}`,
  ])
  stderr.columns = 80
  const lines = headerVersionLines(version, [override], String, '│')
  expect(lines).toEqual([version, 'override: ' + override])
  const banner = renderTerminalHeader([...lines, 'token', 'command'])
  expect(banner.split('\n')).toHaveLength(4)
  const header = trackWorkingHeader(banner)!
  expect(header.render('Loading', 700)).toBe(true)
  expect(writes.at(-1)).toContain('\x1b[5A')
  header.stop()
})

it('starts with the resting graphic and preloads the motion sheet before repainting', () => {
  const { writes } = stubTerminal('iTerm.app')
  const banner = renderTerminalHeader(details)
  expect(imagePayload(banner)).toBe(sprites.dots)
  const header = trackWorkingHeader(banner)!
  expect(header.render('Loading', 500)).toBe(true)
  expect(
    imagePayload(writes.at(-1)!) === sheetForRate(120).toString('base64'),
  ).toBe(true)
  const sheetId = process.pid * 128 + 1
  const firstWidth = sprites.gleamWidths[0]!
  const firstFrameEnd = getHelpLogo(60).frameEnds[0]!
  expect(header.render('Loading', 600 + firstFrameEnd - 1)).toBe(true)
  expect(writes.at(-1)).not.toContain('q=1;')
  expect(writes.at(-1)).toContain(
    `a=p,i=${sheetId},p=3,x=${sprites.width},y=0,w=${firstWidth},h=${sprites.height},c=${(firstWidth * headerImageColumns) / sprites.width},z=1,C=1,`,
  )
  expect(header.render('Loading', 600 + Math.ceil(firstFrameEnd))).toBe(true)
  expect(writes.at(-1)).toContain(`x=${sprites.width + firstWidth},y=0,`)
  expect(writes.at(-1)).toContain('a=T,f=32,o=z,')
  header.stop()
  expect(writes.join('')).toContain(`a=d,d=I,i=${sheetId},`)
})

it.each([500, 700])(
  'uploads the compact spinner sheet once when the first tick is at %i ms',
  async elapsed => {
    const { writes } = stubTerminal('iTerm.app')
    // SSH skips display probing and resolves to 60 Hz before preload.
    vi.stubEnv('SSH_TTY', '/dev/pts/1')
    const header = trackWorkingHeader(renderTerminalHeader(details))!
    await Promise.resolve()
    header.render('Loading', elapsed)
    header.render('Loading', elapsed + 200)
    const uploads = writes.filter(write => write.includes('a=t,f=100'))
    expect(uploads).toHaveLength(1)
    const sheet = imagePayload(uploads[0]!.split('\x1b[?2026h')[0]!)
    expect(sheet === sheetForRate(60).toString('base64')).toBe(true)
    header.stop()
  },
)

it.each(['claimed', 'missed', 'stopped'])(
  'cleans up a %s inline shared image without consuming input',
  outcome => {
    const { writes } = stubTerminal('iTerm.app')
    for (const key of ['SSH_TTY', 'SSH_CONNECTION']) {
      vi.stubEnv(key, undefined)
    }
    vi.stubEnv('TERM_PROGRAM_VERSION', '3.7.10')
    const release = vi.fn(() => outcome === 'claimed')
    shareImage.mockReturnValueOnce({ name: '/socket-test', release })
    const header = trackWorkingHeader(renderTerminalHeader(details))!
    header.render('Loading', 500)
    expect(writes.at(-1)).toContain('a=t,f=100,t=s,')
    expect(writes.at(-1)).toContain('q=2;')
    if (outcome !== 'stopped') {
      header.render('Loading', 610)
      expect(writes.at(-1)!.includes('a=t,f=100,t=d,')).toBe(
        outcome === 'missed',
      )
    }
    header.stop()
    expect(release).toHaveBeenCalledOnce()
  },
)

it('places a compact gleam at its original column and restores the cursor', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const overlay = sprites.gleamOffsets.findIndex(offset => offset > 0)
  expect(overlay).toBeGreaterThan(0)
  const cell = sprites.width / headerImageColumns
  const move = sprites.gleamOffsets[overlay]! / cell
  const output = logo.place(logo.loopFrame, overlay, 0, 0, true, 0)
  const placement = output.split('\x1b[' + move + 'C')[1]
  expect(placement).toContain(',p=3,')
  expect(placement).toContain(
    ',c=' + sprites.gleamWidths[overlay]! / cell + ',z=1,',
  )
  expect(placement).toContain('\x1b[' + move + 'D')
})

it('can restart the gleam at any particle phase without resetting the loop', () => {
  const { frameEnds, loopFrame, loopStartMs } = getHelpLogo()
  const period = frameEnds.at(-1)! - loopStartMs!
  for (const elapsed of [0, 1000, 4000, period * 3 + 10]) {
    const tick = headerLayers(frameEnds, loopFrame, elapsed, 0)
    expect(tick.overlay).toBe(0)
    expect(tick.base).toBeGreaterThanOrEqual(loopFrame)
    expect(
      headerLayers(frameEnds, loopFrame, elapsed, loopStartMs!),
    ).toMatchObject({ base: tick.base, overlay: -1 })
    expect(headerLayers(frameEnds, loopFrame, elapsed % period).base).toBe(
      tick.base,
    )
  }
})

it('restores the selection after a full repaint at the same coordinates', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const { border, fill } = helpPalette.light
  const row = [2, 7, 120, fill, border] as const
  const first = logo.selection(...row)
  expect(first).toContain('c=120,r=3,z=-1')
  expect(logo.selection(...row)).toBe('')
  expect(logo.selection(...row, true)).toBe(first)
})

it('reuses a moved selection until its pixels change or are freed', () => {
  stubTerminal('iTerm.app')
  const { clear, selection } = getHelpLogo()
  const draw = (
    y: number,
    columns = 80,
    theme: keyof typeof helpPalette = 'light',
  ) => {
    const { border, fill } = helpPalette[theme]
    return selection(2, y, columns, fill, border)
  }
  expect(draw(7)).toContain('a=T,')
  expect(draw(8)).toContain('a=p,')
  expect(draw(8, 0)).toContain('a=d,d=i,')
  expect(draw(8)).toContain('a=p,')
  expect(draw(8, 90)).toContain('a=T,')
  expect(draw(8, 90, 'dark')).toContain('a=T,')
  clear()
  expect(draw(8, 90, 'dark')).toContain('a=T,')
})

it('keeps the sheet on resize and frees it on exit', () => {
  const { writes } = stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const id = /,i=(\d+),/u.exec(logo.upload())![1]
  const { border, fill } = helpPalette.light
  const selection = logo.selection(2, 7, 80, fill, border)
  const barId = /,i=(\d+),/u.exec(selection)![1]
  const hidden = logo.hide()
  expect(hidden).toContain(`a=d,d=i,i=${id},`)
  expect(hidden).toContain(`a=d,d=I,i=${barId},`)
  expect(hidden).not.toContain(`a=d,d=I,i=${id},`)
  const frame = logo.place(logo.loopFrame, -1, 2, 1, true, 0)
  expect(frame).toContain(`a=p,i=${id},p=1,`)
  expect(frame).toContain('q=1;')
  expect(frame).not.toContain('f=100,')
  expect(logo.place(logo.loopFrame, -1, 2, 1, false, 0)).not.toContain('q=1;')
  logo.clear()
  expect(writes).toEqual([`\x1b_Ga=d,d=I,i=${id},q=2;\x1b\\`])
})

it('keeps the preview until both animated crops are placed', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo(60)
  const preview = logo.preview(2, 2)
  expect(preview).toContain('\x1b[3;3H')
  expect(imagePayload(preview) === sprites.dots).toBe(true)
  const repeated = logo.preview(2, 2)
  expect(repeated).toContain('a=p,')
  expect(repeated).not.toContain('f=100,')
  const frame = logo.place(logo.loopFrame, -1, 2, 2, true, 0)
  expect(frame).toContain(',p=2,x=')
  expect(frame.indexOf('a=d,d=I,')).toBeGreaterThan(frame.indexOf(',p=2,x='))
  const resized = logo.place(logo.loopFrame, -1, 2, 1, true, 0)
  expect(resized).toContain('\x1b[2;3H')
  expect(resized).toContain(',p=1,x=')
  expect(resized).toContain(',p=2,x=')
  expect(resized).not.toContain('a=d,d=I,')
})

it('lights the current dots and leaves the space between them transparent', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  function pixels(offset: number) {
    const output = logo.place(
      logo.loopFrame + offset,
      60,
      0,
      0,
      false,
      (offset * 1000) / 120,
    )
    expect(output).toContain('a=T,f=32,o=z,')
    return inflateSync(Buffer.from(imagePayload(output), 'base64'))
  }
  const first = pixels(0)
  expect(pixels(0).equals(first)).toBe(true)
  logo.hide()
  expect(pixels(0).equals(first)).toBe(true)
  const later = pixels(120)
  expect(first.length).toBe(later.length)
  expect(first.equals(later)).toBe(false)
  const alpha = first.filter((_, i) => i % 4 === 3)
  expect(alpha.includes(0)).toBe(true)
  expect(alpha.some(value => value > 100)).toBe(true)
  expect(logo.place(logo.loopFrame, -1, 0, 0, true, 0)).toContain('a=d,d=I,')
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

const colorsOf = (row: string) => {
  // eslint-disable-next-line no-control-regex -- The bolt adds ANSI backgrounds.
  const foreground = row.replaceAll(/\x1b\[(?:48;2;\d+;\d+;\d+|49)m/gu, '')
  return [
    ...foreground.matchAll(/\[38;2;([\d;]+)m([ ▀-▟\u{1fb00}-\u{1fb3b}]+)/gu),
  ].flatMap(([, color, cells]) =>
    Array.from(cells!, cell => (cell === ' ' ? '' : color)),
  )
}

it('sweeps the sextant header from the shield to the final t', () => {
  const { writes } = stubTerminal('xterm')
  const header = trackWorkingHeader(renderTerminalHeader(details))!
  const resting = colorsOf(headerRow(0, true))
  for (const [elapsed, left, right] of [
    [800, 0, 6],
    [1120, 10, 17],
    [1440, 24, 28],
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

it('limits interactive and inline playback by iTerm settings, displays and power', () => {
  const screen = '"_spdisplays_resolution" : "1728 x 1117 @ 120.00Hz"'
  expect(terminalFps(screen, '', {}, true, true)).toBe(120)
  expect(terminalFps(screen, '', {}, false, true)).toBe(60)
  expect(terminalFps(screen, '', {}, true, false)).toBe(60)
  expect(terminalFps(screen, ' powermode 1', {}, true, true)).toBe(30)
  expect(
    terminalFps(
      screen,
      'lowpowermode 1',
      { LowPowerModeFrameRate: '15' },
      true,
      true,
    ),
  ).toBe(15)
  expect(
    terminalFps(
      screen,
      '',
      {
        DisableAdaptiveFrameRateInInteractiveApps: '0',
        MaximumFrameRate: '30',
      },
      true,
      true,
    ),
  ).toBe(30)
  expect(
    terminalFps(screen + screen.replace('120.00', '59.94'), '', {}, true, true),
  ).toBe(60)
  expect(terminalFps('', '', {}, true, true)).toBe(60)
})

it.each([10, 15, 24, 30, 60, 75, 90, 120])(
  'selects frames from the same sheet at a %i Hz ceiling',
  fps => {
    stubTerminal('iTerm.app')
    const logo = getHelpLogo(fps)
    const expected =
      fps === 60
        ? sheetForRate(60).toString('base64')
        : sheetForRate(120).toString('base64')
    expect(imagePayload(logo.upload()) === expected).toBe(true)
    expect(logo.frameEnds.at(-1)).toBe(sprites.frameEnds.at(-1))
    expect(logo.frameEnds[logo.loopFrame - 1]).toBe(sprites.loopStartMs)
    expect(logo.frameEnds.length).toBe(
      Math.round((sprites.loopStartMs * fps) / 1000) +
        Math.round(
          ((sprites.frameEnds.at(-1)! - sprites.loopStartMs) * fps) / 1000,
        ),
    )
    const period = logo.frameEnds.at(-1)! - sprites.loopStartMs
    const count = logo.frameEnds.length - logo.loopFrame
    for (const step of [0, 1, 2, count - 1, count]) {
      const elapsed = (step * period) / count + 0.01
      const { base, overlay } = headerLayers(
        logo.frameEnds,
        logo.loopFrame,
        elapsed,
      )
      const index =
        sprites.loopFrame +
        Math.floor(
          ((step % count) * (sprites.frameEnds.length - sprites.loopFrame)) /
            count,
        )
      const { left, top } = spriteCrop(sprites, index)
      const placement = logo.place(base, overlay, 0, 0, true, elapsed)
      expect(placement).toContain(`p=1,x=${left},y=${top},`)
      expect(placement).not.toContain('f=100,')
    }
  },
)

it('retries the selected sheet and lights the original particle frame', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  logo.setRate(60)
  const upload = () => imagePayload(logo.upload())
  expect(upload() === sheetForRate(60).toString('base64')).toBe(true)
  const frame = logo.place(logo.loopFrame + 30, 30, 0, 0, true, 500)
  const crop = spriteCrop(sprites, sprites.loopFrame + 60)
  expect(frame).toContain(`p=1,x=${crop.left},y=${crop.top},`)
  logo.hide()
  expect(upload() === sheetForRate(60).toString('base64')).toBe(true)
  const full = getHelpLogo()
  const reference = full.place(full.loopFrame + 60, 60, 0, 0, true, 500)
  expect(imagePayload(frame)).toBeTruthy()
  expect(imagePayload(frame) === imagePayload(reference)).toBe(true)
  logo.setRate(120)
  expect(upload() === sheetForRate(120).toString('base64')).toBe(true)
})

it('keeps the gleam on the selected particle frame across mask blocks and loop wrap', () => {
  stubTerminal('iTerm.app')
  const full = getHelpLogo()
  const half = getHelpLogo(60)
  // The 60 Hz schedule only includes even source frames. A mask block
  // can start on an odd one, so compare the shared frames on either side.
  const boundary = Math.ceil(sprites.masks.framesPerBlock / 2) * 2
  const last = Math.floor((full.frameEnds.length - full.loopFrame - 1) / 2) * 2
  for (const i of [0, boundary - 2, boundary, last, 0]) {
    const elapsed = (i * 1000) / 120
    const reference = full.place(full.loopFrame + i, 60, 0, 0, true, elapsed)
    const actual = half.place(half.loopFrame + i / 2, 30, 0, 0, true, elapsed)
    expect(reference).toContain('a=T,f=32,o=z,')
    expect(actual).toBe(reference)
  }
})

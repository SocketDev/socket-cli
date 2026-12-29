import { closeSync, readSync } from 'node:fs'
import { brotliCompressSync, inflateSync } from 'node:zlib'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { checkHelpRows } from '../../../../../../scripts/lib/help-rows.mts'
import { Spinner } from '../../../../../../src/utils/spinner.mts'
import {
  headerImageColumns,
  headerLayers,
  spriteCrop,
} from '../../../../../../src/utils/terminal/header/art.mts'
import {
  animatedBlockRows,
  blockLogoGap,
  encodeBlockCells,
  headerRow,
  headerRows,
} from '../../../../../../src/utils/terminal/header/block-logo.mts'
import {
  detectTerminalFps,
  terminalFps,
} from '../../../../../../src/utils/terminal/header/cadence.mts'
import { lightBounds } from '../../../../../../src/utils/terminal/header/light.mts'
import { overrideLabel } from '../../../../../../src/utils/terminal/header/metadata.mts'
import {
  animateHelpHeader,
  clearTerminalHeaderImage,
  cropOrigin,
  getHelpLogo,
  headerVersionLines,
  helpBarPixels,
  releaseInlineImages,
  renderTerminalHeader,
  sheetForRate,
  trackWorkingHeader,
} from '../../../../../../src/utils/terminal/header/render.mts'
import { readHighlights } from '../../../../../../src/utils/terminal/header/sheet.mts'
import sprites from '../../../../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}
import {
  particleTint,
  projectTextMotion,
} from '../../../../../../src/utils/terminal/header/text-motion.mts'
import {
  helpCornerKey,
  helpPalette,
} from '../../../../../../src/utils/terminal/help/palette.mts'
import rowCorners from '../../../../../../src/utils/terminal/help/row-corners.generated.json' with {
  type: 'json',
}

// The fake clock must not drive real macOS subprocesses.
vi.mock(
  import('../../../../../../src/utils/terminal/header/cadence.mts'),
  async original => ({
    ...(await original()),
    detectTerminalFps: vi.fn(async () => 60),
  }),
)

vi.mock(import('node:fs'), async original => {
  const fs = await original()
  return { ...fs, closeSync: vi.fn(fs.closeSync), readSync: vi.fn(fs.readSync) }
})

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
    writableNeedDrain: false,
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

it('omits the override label when no settings were overridden', () => {
  expect(overrideLabel(0)).toBe('')
})

it('lights only the word cell crossed by a word particle', () => {
  const unlit = { phase: undefined, tracks: [] }
  const frame = projectTextMotion(0.5, 1, 0.5, 0.5, unlit, {
    phase: 0.5,
    tracks: [
      {
        cells: [3, 3],
        delay: 0,
        fade: 0.2,
        from: { x: -1, y: 0 },
        radius: 0.1,
        to: { x: 1, y: 0 },
      },
    ],
  })
  expect(frame.wordLights.get(3)?.level).toBeGreaterThan(0)
  expect(frame.wordLights.has(4)).toBe(false)
  expect(frame.lights.size).toBe(0)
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

it('uses the image spacing until the details need room', () => {
  const { stderr } = stubTerminal('xterm')
  const label = 'a'.repeat(45)
  const space = (columns: number) => {
    stderr.columns = columns
    const [line] = renderTerminalHeader([label, 'cwd'], 'help', {
      NO_COLOR: '1',
    }).split('\n')
    return line!.slice(headerRows[0]!.length, -label.length)
  }
  expect(space(110)).toBe(' '.repeat(blockLogoGap))
  expect(space(82)).toBe(' '.repeat(7))
  expect(space(76)).toBe(' ')
})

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

it.each([15, 30, 60, 120])(
  'uses the probed %i Hz rate for first paint and spinner ticks',
  async fps => {
    const { stderr, writes } = stubTerminal('iTerm.app')
    vi.stubEnv('SSH_TTY', undefined)
    vi.stubEnv('SSH_CONNECTION', undefined)
    vi.useFakeTimers()
    vi.mocked(detectTerminalFps).mockResolvedValueOnce(fps)
    const spinner = new Spinner({
      stream: stderr as unknown as NodeJS.WriteStream,
    })
    const header = trackWorkingHeader(renderTerminalHeader(details))!
    const render = vi.spyOn(header, 'render')
    spinner.workingHeader = header
    try {
      spinner.start('Loading')
      await vi.advanceTimersByTimeAsync(440)
      expect(writes).toEqual(['\r\x1b[KLoading'])
      await vi.advanceTimersByTimeAsync(159)
      expect(writes).toEqual(['\r\x1b[KLoading'])
      await vi.advanceTimersByTimeAsync(80)
      const first = writes.find(write => write.includes('a=t,f=100'))!
      expect(
        imagePayload(
          first.split('\x1b_Ga=t,f=32')[0]!.split('\x1b[?2026h')[0]!,
        ) === sheetForRate(fps).toString('base64'),
      ).toBe(true)
      render.mockClear()
      await vi.advanceTimersByTimeAsync(1000)
      expect(render.mock.calls.length).toBeLessThanOrEqual(
        Math.ceil(1000 / Math.floor(1000 / fps)),
      )
      expect(render.mock.calls.length).toBeGreaterThanOrEqual(fps)
    } finally {
      spinner.stop()
    }
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('uses the full sheet when the display probe is still pending at first paint', () => {
  vi.stubEnv('SSH_TTY', undefined)
  vi.stubEnv('SSH_CONNECTION', undefined)
  const { writes } = stubTerminal('iTerm.app')
  const banner = renderTerminalHeader(details)
  expect(imagePayload(banner)).toBe(sprites.dots)
  const header = trackWorkingHeader(banner)!
  expect(header.render('Loading', 500)).toBe(true)
  expect(writes).toEqual(['\r\x1b[KLoading'])
  const sheetId = process.pid * 128 + 1
  const firstFrameEnd = getHelpLogo(60).frameEnds[0]!
  expect(header.render('Loading', 600 + firstFrameEnd - 1)).toBe(true)
  const upload = writes.at(-1)!.split('\x1b[?2026h')[0]!
  expect(imagePayload(upload) === sheetForRate(120).toString('base64')).toBe(
    true,
  )
  expect(writes.at(-1)).not.toContain('q=1;')
  expect(writes.at(-1)).not.toContain(',p=3,')
  expect(header.render('Loading', 600 + Math.ceil(2 * firstFrameEnd))).toBe(
    true,
  )
  expect(writes.at(-1)).not.toContain(',p=3,')
  expect(writes.at(-1)).toContain('a=T,f=32,o=z,')
  const beforeStop = writes.length
  header.stop()
  expect(writes).toHaveLength(beforeStop + 1)
  expect(writes.at(-1)).toContain(`a=d,d=I,i=${sheetId},`)
})

it.each(['ssh', 'failed allocation'])(
  'skips direct upload when a %s spinner stops before animation',
  async mode => {
    const { writes } = stubTerminal('iTerm.app')
    vi.stubEnv('TERM_PROGRAM_VERSION', '3.7.10')
    vi.stubEnv('SSH_CONNECTION', undefined)
    vi.stubEnv('SSH_TTY', mode === 'ssh' ? '/dev/pts/1' : undefined)
    shareImage.mockClear()
    const header = trackWorkingHeader(renderTerminalHeader(details))!
    header.render('Loading', 450)
    await Promise.resolve()
    header.render('Loading', 500)
    header.render('Loading', 599)
    header.stop()
    expect(shareImage).toHaveBeenCalledTimes(mode === 'ssh' ? 0 : 1)
    expect(writes.join('')).not.toContain('a=t,')
  },
)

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
    const sheet = imagePayload(
      uploads[0]!.split('\x1b_Ga=t,f=32')[0]!.split('\x1b[?2026h')[0]!,
    )
    expect(sheet === sheetForRate(60).toString('base64')).toBe(true)
    header.stop()
  },
)

it('lets a late spinner preload once at the next sweep and reuse it silently', () => {
  const { writes } = stubTerminal('iTerm.app')
  vi.stubEnv('SSH_TTY', '/dev/pts/1')
  const header = trackWorkingHeader(renderTerminalHeader(details))!
  header.render('Loading', 1100)
  expect(writes.at(-1)).toContain('a=T,f=32,')
  header.render('Loading', 5601)
  expect(writes.at(-1)).toContain('a=t,f=32,')
  for (const time of [6100, 8600, 10601, 11100]) {
    header.render('Loading', time)
    const frame = writes.at(-1)!
    expect(frame).not.toContain('f=32,')
    expect(frame).not.toContain('q=1;')
  }
  expect(writes.at(-1)).toContain('z=2,C=1,q=2;')
  header.stop()
})

it.each(['claimed', 'missed', 'stopped', 'unavailable'])(
  'cleans up a %s inline shared image without consuming input',
  async outcome => {
    const { writes } = stubTerminal('iTerm.app')
    for (const key of ['SSH_TTY', 'SSH_CONNECTION']) {
      vi.stubEnv(key, undefined)
    }
    vi.stubEnv('TERM_PROGRAM_VERSION', '3.7.10')
    const release = vi.fn(() => outcome === 'claimed')
    if (outcome !== 'unavailable') {
      shareImage.mockReturnValueOnce({ name: '/socket-test', release })
    }
    const header = trackWorkingHeader(renderTerminalHeader(details))!
    header.render('Loading', 450)
    await Promise.resolve()
    header.render('Loading', 500)
    if (outcome !== 'unavailable') {
      expect(writes.at(-1)).toContain('a=t,f=100,t=s,')
      expect(writes.at(-1)).toContain('q=2;')
    }
    if (outcome !== 'stopped') {
      const free = vi.fn(() => true)
      if (outcome === 'claimed') {
        shareImage.mockReturnValueOnce({ name: '/socket-light', release: free })
      }
      header.render('Loading', 1100)
      expect(writes.at(-1)).toContain(
        outcome === 'claimed' ? 'a=T,f=32,o=z,t=s,' : 'a=T,f=32,o=z,t=d,',
      )
      expect(writes.at(-1)!.includes('a=t,f=100,t=d,')).toBe(
        outcome !== 'claimed',
      )
    }
    header.stop()
    expect(release).toHaveBeenCalledTimes(outcome === 'unavailable' ? 0 : 1)
  },
)

it('falls back when the requested rate, file or digest is missing', () => {
  const entry = sprites.opening[60]
  expect(
    readHighlights(entry, new URL('./missing.bin', import.meta.url)),
  ).toBeUndefined()
  expect(readHighlights({ ...entry, digest: 'old' })).toBeUndefined()
  vi.mocked(readSync).mockReturnValueOnce(0)
  expect(readHighlights(entry)).toBeUndefined()
  expect(getHelpLogo(75).prepareLights()).toBe('')
})

it.each([
  [15, 15],
  [30, 30],
  [60, 60],
  [90, 120],
  [93, 120],
  [105, 120],
  [120, 120],
] as const)(
  'places pixel-identical opening strips at %i Hz from the %i Hz image even on late ticks',
  (fps, storedRate) => {
    stubTerminal('iTerm.app')
    const logo = getHelpLogo(fps)
    const { height, width } = sprites.opening[storedRate]
    expect(width).toBeLessThanOrEqual(10_000)
    expect(height).toBeLessThanOrEqual(10_000)
    const upload = logo.prepareLights()
    expect(logo.prepareLights()).toBe('')
    const pixels = inflateSync(Buffer.from(imagePayload(upload), 'base64'))
    expect(pixels.length).toBe(width * height * 4)
    const frames = []
    for (let i = 0; i < logo.loopFrame; i++) {
      const t = (i * 1000) / fps + 0.001
      const { base, overlay } = headerLayers(logo.frameEnds, logo.loopFrame, t)
      const late = headerLayers(logo.frameEnds, logo.loopFrame, t + 4)
      if (late.base === base && t + 4 < logo.sweepMs) {
        expect(late.overlay).toBe(overlay)
      }
      const frame = logo.place(base, overlay, 0, 0, false, t)
      expect(frame).not.toContain('a=T,')
      const tile =
        /,p=1,(?:x=(\d+),)?(?:y=(\d+),)?w=(\d+),h=(\d+),c=\d+,z=2,/u.exec(frame)
      if (tile) {
        expect(Number(tile[4])).toBe(sprites.height)
        frames.push({
          base,
          overlay,
          left: Number(tile[1] ?? 0),
          top: Number(tile[2] ?? 0),
          columns: Number(tile[3]),
        })
      }
    }
    expect(frames.length).toBeGreaterThan(0)
    expect(logo.cycleMs).toBe(5000)
    for (const { base, overlay } of frames) {
      const t = logo.frameEnds[base - 1]! - logo.sweepMs + 4
      const elapsed = logo.cycleMs * 11 + t
      const replay = headerLayers(
        logo.frameEnds,
        logo.loopFrame,
        elapsed,
        elapsed % logo.cycleMs,
      )
      expect(replay.base).toBe(base)
      expect(replay.overlay).toBe(overlay)
      const placed = logo.place(base, overlay, 0, 0, false, elapsed)
      expect(placed).toContain('z=2,')
      expect(placed).not.toContain('a=T,')
    }
    releaseInlineImages()
    for (const { base, columns, left, overlay, top } of frames) {
      const live = logo.place(base, overlay, 0, 0, false, logo.sweepMs + 1)
      const data = inflateSync(Buffer.from(imagePayload(live), 'base64'))
      expect(data.length).toBe(columns * sprites.height * 4)
      for (let y = 0; y < sprites.height; y++) {
        const start = ((top + y) * width + left) * 4
        if (
          !pixels
            .subarray(start, start + columns * 4)
            .equals(data.subarray(y * columns * 4, (y + 1) * columns * 4))
        ) {
          throw new Error(`Wrong highlight for frame ${base}, row ${y}`)
        }
      }
    }
    logo.hide()
  },
)

it('switches between cached and live strips without leaving an old light behind', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo(60)
  const id = /,i=(\d+),/u.exec(logo.prepareLights())![1]
  const paint = (tick: number) =>
    logo.place(logo.loopFrame + tick, 29, 0, 0, true, 500)
  expect(paint(30)).toContain(`a=p,i=${id},p=1,`)
  const miss = paint(31)
  expect(miss).toContain(`a=d,d=i,i=${id},p=1,`)
  expect(miss).toContain('a=T,f=32,')
  const hit = paint(30)
  expect(hit).toContain(`a=d,d=I,i=${logo.sheetId + 1},`)
  expect(hit).toContain(`a=p,i=${id},p=1,`)
  const end = () => logo.place(logo.loopFrame, -1, 0, 0, true, logo.sweepMs)
  expect(end()).toContain(`a=d,d=i,i=${id},p=1,`)
  expect(end()).not.toContain(`i=${id},`)
  expect(logo.hide()).toContain(`a=d,d=i,i=${id},`)
  expect(paint(30)).toContain(`a=p,i=${id},p=1,`)
  expect(releaseInlineImages()).toContain(`a=d,d=I,i=${id},`)
})

it('releases opening highlights when the particle and sweep clocks run independently', async () => {
  stubTerminal('iTerm.app')
  vi.resetModules()
  vi.doMock(
    '../../../../../../src/utils/terminal/header/sprites.generated.json',
    () => ({
      default: { ...sprites, periods: { ...sprites.periods, shield: 10_000 } },
    }),
  )
  try {
    const { getHelpLogo: getIndependentLogo } = await import(
      '../../../../../../src/utils/terminal/header/render.mts'
    )
    const logo = getIndependentLogo(60)
    try {
      const id = /,i=(\d+),/u.exec(logo.prepareLights())![1]
      const next = logo.place(logo.loopFrame, -1, 0, 0, true, logo.sweepMs)
      expect(next).toContain(`a=d,d=I,i=${id},`)
    } finally {
      logo.clear()
    }
  } finally {
    vi.doUnmock(
      '../../../../../../src/utils/terminal/header/sprites.generated.json',
    )
    vi.resetModules()
  }
})

it('uploads a highlight over the lettering when the sprite has a word light mask', async () => {
  stubTerminal('iTerm.app')
  const { width } = lightBounds('word', sprites.width)
  const size = width * sprites.height
  const mask = Buffer.alloc(size + Math.ceil(size / 8))
  mask.fill(127, 0, size)
  const overlay = sprites.firstGleam
  const positions = [...sprites.light.positions]
  positions[overlay] = 20
  vi.resetModules()
  vi.doMock(
    '../../../../../../src/utils/terminal/header/sprites.generated.json',
    () => ({
      default: {
        ...sprites,
        light: { ...sprites.light, positions, shield: false, word: true },
        masks: {
          frameCount: 1,
          framesPerBlock: 1,
          shield: [],
          word: [brotliCompressSync(mask).toString('base64')],
        },
      },
    }),
  )
  try {
    const { getHelpLogo: getWordLogo } = await import(
      '../../../../../../src/utils/terminal/header/render.mts'
    )
    const logo = getWordLogo()
    try {
      const frame = logo.place(logo.loopFrame, overlay, 0, 0, true, 0)
      expect(frame).toContain(`a=T,f=32,o=z,t=d,i=${logo.sheetId + 2},`)
      expect(frame).not.toContain(`a=T,f=32,o=z,t=d,i=${logo.sheetId + 1},`)
    } finally {
      logo.clear()
    }
  } finally {
    vi.doUnmock(
      '../../../../../../src/utils/terminal/header/sprites.generated.json',
    )
    vi.resetModules()
  }
})

it('releases an unread opening image and retries with live strips', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo(60)
  const release = vi.fn(() => false)
  logo.useSharedLights(() => ({ name: '/socket-test', release }))
  expect(logo.prepareLights()).toContain('t=s,')
  const paint = () => logo.place(logo.loopFrame + 30, 29, 0, 0, false, 500)
  for (let i = 0; i < 3; i++) {
    expect(paint()).not.toContain('a=T,')
  }
  const retry = paint()
  expect(retry).toContain('a=d,d=I,')
  expect(retry).toContain('a=T,f=32,o=z,t=d,')
  logo.hide()
  expect(release).toHaveBeenCalledOnce()
})

it('shares the same compressed light pixels and reuses the placement on a repaint', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const paint = () => logo.place(logo.loopFrame, 60, 0, 0, true, 0)
  const direct = Buffer.from(imagePayload(paint()), 'base64')
  logo.hide()
  const release = vi.fn(() => true)
  const share = vi.fn((_data: Uint8Array) => ({
    name: '/socket-test',
    release,
  }))
  logo.useSharedLights(share)
  const first = paint()
  const data = share.mock.calls[0]![0]
  expect(first).toContain(`a=T,f=32,o=z,t=s,S=${data.length},`)
  expect(first).toContain(
    'q=2;' + Buffer.from('/socket-test').toString('base64'),
  )
  expect(direct.equals(data)).toBe(true)
  expect(paint()).not.toContain('a=T,')
  expect(share).toHaveBeenCalledOnce()
  logo.hide()
  expect(release).toHaveBeenCalledOnce()
  expect(paint()).toContain('t=s,')
  logo.clear()
  expect(release).toHaveBeenCalledTimes(2)
})

it.each(['missed', 'failed'])(
  'falls back after a %s highlight transfer',
  outcome => {
    stubTerminal('iTerm.app')
    const logo = getHelpLogo()
    const release = vi.fn(() => false)
    const share = vi.fn(() =>
      outcome === 'missed' ? { name: '/socket-test', release } : undefined,
    )
    logo.useSharedLights(share)
    for (let i = 0; i < 10; i++) {
      const frame = logo.place(logo.loopFrame + i, 60, 0, 0, false, i * 10)
      const local = outcome === 'missed' && i < 4
      expect(frame).toContain(local ? 't=s,' : 't=d,')
    }
    logo.hide()
    expect(share).toHaveBeenCalledTimes(outcome === 'missed' ? 4 : 1)
    expect(release).toHaveBeenCalledTimes(outcome === 'missed' ? 4 : 0)
  },
)

it('skips empty light strips and removes the previous light just once', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const place = (overlay: number) =>
    logo.place(logo.loopFrame, overlay, 0, 0, false, 0)
  expect(place(0)).not.toContain('a=T,f=32')
  const lit = place(60)
  expect(lit).toContain('a=T,f=32')
  expect(place(0)).toContain('a=d,d=I,')
  expect(place(1)).not.toContain('a=d,')
  expect(place(60)).toBe(lit)
})

it('skips transparent sweep placements and clears a visible sweep once', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const place = (overlay: number) =>
    logo.place(logo.loopFrame, overlay, 0, 0, false, 0)
  expect(sprites.firstGleam).toBeGreaterThan(0)
  expect(place(sprites.firstGleam - 1)).not.toContain(',p=3,')
  expect(place(sprites.firstGleam)).toContain(',p=3,')
  expect(place(0)).toContain(',p=3,')
  expect(place(1)).not.toContain(',p=3,')
  expect(place(sprites.firstGleam)).toContain(',p=3,')
  expect(place(-1)).toContain(',p=3,')
  expect(place(-1)).not.toContain(',p=3,')
})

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

it('leaves the last cursor move to the frame restore on a word-only sweep', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const overlay = sprites.gleamOffsets.findIndex(
    offset => offset >= sprites.width / 2,
  )
  expect(overlay).toBeGreaterThan(0)
  const move =
    (sprites.gleamOffsets[overlay]! * headerImageColumns) / sprites.width
  const frame = logo.place(logo.loopFrame + overlay, overlay, 2, 1, false, 0)
  expect(frame).toContain('\x1b[' + move + 'C')
  expect(frame).not.toContain('\x1b[' + move + 'D')
  expect(frame.endsWith('\x1b8')).toBe(true)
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

it.each(['light', 'dark'] as const)(
  'preserves %s bar pixels at narrow and wide sizes',
  theme => {
    stubTerminal('iTerm.app')
    const { selection } = getHelpLogo()
    const { border, fill } = helpPalette[theme]
    for (const columns of [44, 92, 300, 512]) {
      for (const lines of [1, 2]) {
        const output = selection(1, 2, columns, fill, border, false, {
          lines,
          rows: lines + 2,
          offset: 0,
        })
        const pixels = inflateSync(Buffer.from(imagePayload(output), 'base64'))
        const image = helpBarPixels(columns, fill, border, lines)
        expect(image && pixels.equals(image.pixels)).toBe(true)
      }
    }
  },
)

it('has the right artwork for every Help row in each theme', () => {
  checkHelpRows()
})

it('skips a truncated corner before reading its pixels', () => {
  const tiles: Record<string, string> = rowCorners
  const key = helpCornerKey('#123456')
  try {
    tiles[key] = 'AA=='
    expect(helpBarPixels(80, '#123456')).toBeUndefined()
  } finally {
    delete tiles[key]
  }
})

it('clears a stale row and keeps Help usable if artwork is unavailable', () => {
  stubTerminal('iTerm.app')
  const { missingRows, selection } = getHelpLogo()
  const { border, fill } = helpPalette.dark
  expect(selection(1, 2, 80, fill, border)).toContain('a=T,')
  expect(selection(1, 3, 80, '#123456')).toContain('a=d,d=i,')
  expect(selection(1, 3, 80, '#123456')).toBe('')
  expect([...missingRows]).toEqual(['#123456/'])
  expect(selection(1, 2, 80, fill, border)).toContain('a=p,')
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

it('reuses both uploaded bar heights and discards hidden images after a repaint', () => {
  stubTerminal('iTerm.app')
  const { selection } = getHelpLogo()
  const { border, fill } = helpPalette.dark
  const draw = (lines: number) =>
    selection(1, 2, 92, fill, border, false, {
      lines,
      offset: 0,
      rows: lines + 2,
    })
  const first = draw(1)
  const wrapped = draw(2)
  expect(first).toContain('a=T,')
  expect(wrapped).toContain('r=4,')
  const id = /,i=(\d+),/u.exec(first)![1]
  const other = /a=T,.*?,i=(\d+),/u.exec(wrapped)![1]
  expect(other).not.toBe(id)
  expect(wrapped).toContain(`a=d,d=i,i=${id},`)
  const back = draw(1)
  expect(back).toContain(`a=d,d=i,i=${other},`)
  expect(back).toContain(`a=p,i=${id},`)
  expect(draw(2)).toContain(`a=p,i=${other},`)
  expect(draw(2)).toBe('')
  expect(selection(1, 2, 92, fill, border, true)).toContain('a=T,')
  expect(draw(2)).toContain('a=T,')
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

it('omits only the default source coordinates on Kitty placements', () => {
  expect(cropOrigin(0, 0)).toBe('')
  expect(cropOrigin(0, 81)).toBe('y=81,')
  expect(cropOrigin(70, 0)).toBe('x=70,')
  expect(cropOrigin(70, 81)).toBe('x=70,y=81,')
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
  expect(resized).toMatch(/,p=2,x=\d+,w=/u)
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
  const repaint = logo.place(logo.loopFrame, 60, 3, 2, true, 0)
  expect(repaint).toContain(`a=p,i=${logo.sheetId + 1},p=1,`)
  expect(repaint).toContain('z=2,C=1,q=2;')
  expect(repaint).not.toContain('a=T,')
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
    expect(activeFrame).toContain(
      graphical ? 'a=p,' : `\x1b[${headerRows.length + 1}A`,
    )
    const beforeStop = writes.length
    if (outcome === 'abort') {
      abort.abort()
    } else if (outcome === 'failure') {
      spinner.failAndStop('failed')
    } else {
      spinner.successAndStop('done')
    }
    expect(writes).toHaveLength(beforeStop + 1)
    expect(writes.at(-1)).toContain('\x1b[?25h')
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

// Replay only the cursor and color commands emitted by the inline logo.
function paintCells(output: string, rows: string[][] = [[], [], []]) {
  let row = 0
  let column = 0
  let foreground = ''
  let background = ''
  // eslint-disable-next-line no-control-regex -- Decode ANSI cursor and color escapes.
  const tokenPattern = /\x1b\[([\d;]*)([BCEm])|./gu
  for (const [token, value, command] of output.matchAll(tokenPattern)) {
    if (command === 'B' || command === 'E') {
      row += Number(value || 1)
      column = 0
    } else if (command === 'C') {
      column += Number(value || 1)
    } else if (command === 'm') {
      if (value!.startsWith('4')) {
        background = value === '49' ? '' : value!
      } else {
        foreground = value === '39' ? '' : value!
      }
    } else {
      rows[row]![column++] =
        token + '/' + (token === ' ' ? '' : foreground) + '/' + background
    }
  }
  return rows
}

function replayMark(output: string, rows: string[][]) {
  const mark = output.split('\x1b[4A')[1]
  return mark ? paintCells(mark.slice(0, -2), rows) : rows
}

it('moves past unchanged cells between two glints without rewriting their color', () => {
  const fragment = encodeBlockCells(
    [
      ['█', 0xff0000],
      ['🬸', 0xffffff, 0xaabbcc],
      [' ', 0],
      ['▚', 0xff0000],
    ],
    0,
    4,
    Uint8Array.of(1, 0, 0, 1),
  )
  expect(fragment).toBe('\x1b[38;2;255;0;0m█\x1b[2C▚\x1b[39m')
})

it('matches every full Unicode frame when sending only changed cells', () => {
  const { writes } = stubTerminal('xterm')
  const header = trackWorkingHeader(renderTerminalHeader(details))!
  const rows = paintCells(animatedBlockRows(0).join('\x1b[1B\r'))
  let skipped = 0
  for (let i = 0; i < 320; i++) {
    const elapsed = i * 17
    const count = writes.length
    expect(header.render('Loading', elapsed + 600)).toBe(true)
    if (writes.length > count) {
      replayMark(writes.at(-1)!, rows)
    } else {
      skipped++
    }
    expect(rows).toEqual(
      paintCells(animatedBlockRows(elapsed).join('\x1b[1B\r')),
    )
  }
  expect(skipped).toBeGreaterThan(0)
  expect(writes.some(write => write.includes('\x1b[C'))).toBe(true)
})

it('keeps status text while output drains and resumes at the current frame', () => {
  const { stderr, writes } = stubTerminal('xterm')
  const header = trackWorkingHeader(renderTerminalHeader(details))!
  stderr.writableNeedDrain = true
  header.render('Loading', 900)
  header.render('Loading', 950)
  expect(writes).toEqual(['\r\x1b[KLoading'])
  stderr.writableNeedDrain = false
  header.render('Loading', 1100)
  const rows = paintCells(animatedBlockRows(0).join('\x1b[1B\r'))
  expect(replayMark(writes.at(-1)!, rows)).toEqual(
    paintCells(animatedBlockRows(500).join('\x1b[1B\r')),
  )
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

it.each([
  ['a first line as wide as the terminal', 'x'.repeat(120) + '\nUsage'],
  ['a blank prefix before Unicode help', '\nCommand ✓\nUsage'],
])('leaves %s to the regular help printer', async (_name, help) => {
  const { helpWrites, writes } = stubTerminal('xterm')
  const banner = renderTerminalHeader(details, 'help')
  await expect(animateHelpHeader(banner, help)).resolves.toBe(false)
  expect(writes).toEqual([])
  expect(helpWrites).toEqual([])
})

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

it('closes the sprite file and reports an incomplete image after an early EOF', () => {
  const read = vi.mocked(readSync).mockReturnValueOnce(0)
  const closed = vi.mocked(closeSync)
  closed.mockClear()
  expect(() => sheetForRate(10)).toThrow('Incomplete header image')
  const fd = read.mock.lastCall?.[0]
  expect(fd).toEqual(expect.any(Number))
  expect(closed).toHaveBeenCalledWith(fd)
})

it.each([
  [10, 12],
  [12, 9],
  [15, 12],
  [20, 9],
  [24, 18],
  [30, 12],
  [60, 9],
  [75, 18],
  [90, 18],
  [120, 18],
] as const)(
  'selects frames at %i Hz from the first %i rows of the same sheet',
  (fps, rows) => {
    stubTerminal('iTerm.app')
    const logo = getHelpLogo(fps)
    const expected = sheetForRate(fps)
    expect(expected.readUInt32BE(16)).toBe(3500)
    expect(expected.readUInt32BE(20)).toBe(rows * sprites.height)
    expect(imagePayload(logo.upload()) === expected.toString('base64')).toBe(
      true,
    )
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

it('clears a stale live highlight after a jump into the pause', () => {
  stubTerminal('iTerm.app')
  const logo = getHelpLogo()
  const paint = (base: number) => logo.place(base, 60, 0, 0, true, 0)
  expect(paint(logo.loopFrame + 60)).toContain('a=T,f=32,')
  expect(paint(logo.loopFrame + sprites.masks.frameCount)).toContain('a=d,d=I,')
  expect(paint(logo.frameEnds.length - 1)).not.toContain('a=T,f=32,')
  expect(paint(logo.loopFrame + 60)).toContain('a=T,f=32,')
})

it('keeps the gleam on the selected particle frame across mask blocks and loop wrap', () => {
  stubTerminal('iTerm.app')
  const full = getHelpLogo()
  const half = getHelpLogo(60)
  // The 60 Hz schedule only includes even source frames. A mask block
  // can start on an odd one, so compare the shared frames on either side.
  const boundary = Math.ceil(sprites.masks.framesPerBlock / 2) * 2
  const last = Math.floor((sprites.masks.frameCount - 1) / 2) * 2
  for (const i of [0, boundary - 2, boundary, last, 0]) {
    const elapsed = (i * 1000) / 120
    const reference = full.place(full.loopFrame + i, 60, 0, 0, true, elapsed)
    // Force a fresh upload for both clocks instead of a cached placement.
    full.hide()
    const actual = half.place(half.loopFrame + i / 2, 30, 0, 0, true, elapsed)
    expect(reference).toContain('a=T,f=32,o=z,')
    expect(actual).toBe(reference)
  }
})

it('leaves trailing untouched cells out of a partial repaint', () => {
  const fragment = encodeBlockCells(
    [
      ['█', 0xff0000],
      ['▚', 0xff0000],
      [' ', 0],
    ],
    0,
    3,
    Uint8Array.of(1, 0, 0),
  )
  expect(fragment).toBe('\x1b[38;2;255;0;0m█\x1b[39m')
})

it('uses the last gradient stop when a particle extends beyond it', () => {
  const shield = [{ b: 30, g: 20, offset: 0.5, opacity: 1, r: 10 }]
  const particles = [
    { b: 90, g: 80, offset: 0, opacity: 0.2, r: 70 },
    { b: 30, g: 20, offset: 0.75, opacity: 0.8, r: 10 },
  ]
  expect(
    particleTint(1, 'shield', {
      shield,
      particles,
      bolt: [],
      originalParticles: [],
      spill: [],
      word: [],
      wordParticles: [],
    }),
  ).toEqual({ color: [10, 20, 30], opacity: 0.8 * 0.31 })
})

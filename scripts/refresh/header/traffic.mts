// Sample the actual encoders while building the designer. No counters or
// logging run during a CLI session. Nothing is sent to a terminal here.
import { statSync } from 'node:fs'

import { playbackRates, sampleTime } from './highlights.mts'
import {
  gleamCyclePhase,
  headerLayers,
} from '../../../src/utils/terminal/header/art.mts'
import {
  createBlockFrame,
  headerRow,
  headerRows,
} from '../../../src/utils/terminal/header/block-logo.mts'
import {
  getHelpLogo,
  inlineBlockUpdate,
  releaseInlineImages,
  spinInterval,
} from '../../../src/utils/terminal/header/render.mts'
import { highlightsUrl } from '../../../src/utils/terminal/header/sheet.mts'
import { helpPalette } from '../../../src/utils/terminal/help/palette.mts'
import { sharedImageName } from '../../../src/utils/terminal/kitty/memory.mts'

const seconds = 10
const columns = 92
const sampleName = sharedImageName()

// A stable image ID length keeps the report independent of the build PID.
// Kitty commands and Base64 data are ASCII.
function bytes(output: string) {
  return output.replace(/,i=\d+,/gu, ',i=1234567,').length
}

function measureBars(theme: keyof typeof helpPalette) {
  const logo = getHelpLogo()
  const { border, fill, hover } = helpPalette[theme]
  const selection = bytes(logo.selection(1, 2, columns, fill, border))
  const move = bytes(logo.selection(1, 3, columns, fill, border))
  const over = bytes(logo.hover(1, 4, columns, hover))
  const wrapped = bytes(
    logo.selection(1, 5, columns, fill, border, false, {
      lines: 2,
      offset: 0,
      rows: 4,
    }),
  )
  const reuse = bytes(logo.selection(1, 6, columns, fill, border))
  const cleanup = bytes(releaseInlineImages())
  return { selection, move, over, wrapped, reuse, cleanup }
}

function measureBlocks(fps: number) {
  const frame = createBlockFrame()
  const interval = Math.floor(spinInterval(fps))
  let checks = 0,
    writes = 0,
    total = 0,
    last = -1
  for (let t = 0; t < seconds * 1000; t += interval) {
    checks++
    const tick = Math.floor((t * fps) / 1000)
    if (tick === last) {
      continue
    }
    last = tick
    if (frame.update(t)) {
      total += Buffer.byteLength(inlineBlockUpdate(frame))
      writes++
    }
  }
  return { checks, writes, total }
}

function measureGraphics(fps: number, local: boolean) {
  const logo = getHelpLogo(fps)
  const graphics = {
    opening: 0,
    openingShared: 0,
    firstFive: 0,
    openingPeak: 0,
    peak: 0,
    sharedBytes: 0,
    total: 0,
    writes: 0,
    placements: 0,
    placementCount: 0,
    messages: 0,
    pixels: 0,
    uploads: 0,
    controls: 0,
  }
  if (local) {
    // Exercise the same encoder without publishing any real memory objects.
    logo.useSharedLights(data => {
      graphics.sharedBytes += data.length
      return { name: sampleName, release: () => true }
    })
  }
  graphics.opening = bytes(logo.prepareLights())
  graphics.openingShared = graphics.sharedBytes
  graphics.sharedBytes = 0
  let last = -1,
    previous = -1
  for (let i = 0; i < fps * seconds; i++) {
    const t = sampleTime(i, fps)
    const { base, overlay } = headerLayers(
      logo.frameEnds,
      logo.loopFrame,
      t,
      gleamCyclePhase(t, logo.sweepMs),
    )
    if (base === last && overlay === previous) {
      continue
    }
    const redraw = i === 0 || (previous >= 0 && overlay < 0)
    const output = logo.place(base, overlay, 2, 1, redraw, t)
    last = base
    previous = overlay
    graphics.writes++
    const size = bytes(output)
    graphics.total += size
    graphics.peak = Math.max(graphics.peak, size)
    if (t < 5000) {
      graphics.firstFive += size
      graphics.openingPeak = Math.max(graphics.openingPeak, size)
    }
    // Count each chunk of a light strip, including its control bytes.
    // eslint-disable-next-line no-control-regex -- Split Kitty commands from cursor controls.
    for (const [command] of output.matchAll(/\x1b_G[^\x1b]*\x1b\\/gu)) {
      if (command.startsWith('\x1b_Ga=p,')) {
        graphics.placementCount++
        graphics.placements += bytes(command)
      } else if (
        command.startsWith('\x1b_Ga=T,') ||
        command.startsWith('\x1b_Gq=')
      ) {
        graphics.messages++
        graphics.pixels += bytes(command)
        if (command.startsWith('\x1b_Ga=T,')) {
          graphics.uploads++
        }
      }
    }
  }
  graphics.controls = graphics.total - graphics.placements - graphics.pixels
  releaseInlineImages()
  return graphics
}

function measureRate(fps: number) {
  const logo = getHelpLogo(fps)
  const sheet = logo.sheet
  const upload = logo.upload(sheet)
  const shared = bytes(logo.uploadLocal(sampleName, 's'))
  const direct = bytes(upload)
  const chunks = upload.split('\x1b_G').length - 1
  releaseInlineImages()
  return {
    fps,
    sheet: sheet.length,
    direct,
    shared,
    chunks,
    graphics: measureGraphics(fps, false),
    local: measureGraphics(fps, true),
    blocks: measureBlocks(fps),
  }
}

export function measureTraffic() {
  const logo = getHelpLogo()
  try {
    const still = bytes(logo.preview(2, 1))
    const move = bytes(logo.preview(2, 2))
    releaseInlineImages()
    return {
      seconds,
      columns,
      still,
      move,
      text: Buffer.byteLength(
        headerRows.map((_, i) => headerRow(i, true)).join('\n'),
      ),
      bars: { dark: measureBars('dark'), light: measureBars('light') },
      cacheBytes: statSync(highlightsUrl, { throwIfNoEntry: false })?.size ?? 0,
      rates: playbackRates.map(measureRate),
    }
  } finally {
    releaseInlineImages()
  }
}

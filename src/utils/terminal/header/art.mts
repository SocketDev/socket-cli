// The primary sprite sweep uses this coordinate range.
export const headerColumns = 28
export const headerImageColumns = 40
export const headerLogoGap = 2
// The particle sheet stores the shield and lettering side by side.
export function shieldTileWidth(width: number) {
  return (width * 7) / headerImageColumns
}
// Sprite rows include transparent space beyond the rightmost letter.
export function headerInkColumns(width: number, right: number) {
  return Math.ceil(((right + 1) * headerImageColumns) / width)
}

export const headerFps = 120
export const copyFeedbackMs = 3000

export const gleamDuration = 1000
export const gleamInterval = 4000
const gleamPause = gleamInterval - gleamDuration

// Match a common particle loop when it costs at most half a second of
// rest. Keep the sweep speed and independent particle clocks intact.
export function gleamCycle(
  duration: number,
  periods: { shield: number; word: number },
) {
  const cycle = duration + gleamPause
  const loop = Math.max(periods.shield, periods.word)
  const replayLights =
    duration > 0 && Math.abs(loop - cycle) <= 500 && canCropSheet(periods)
  return { cycleMs: replayLights ? loop : cycle, replayLights }
}

// Ease the Unicode block lighting in and out at the ends of the sweep.
export function gleamActivity(phase: number, duration: number) {
  return Math.max(0, Math.min(1, Math.min(phase, duration - phase) / 120))
}

export const gleamRadius = 3
export type GleamColors = Record<'peak' | 'edge' | 'shield', readonly number[]>

type HeaderSchedule = { frameEnds: readonly number[]; loopFrame: number }

export function headerTiming(
  layout: HeaderSchedule & {
    periods: { shield: number; word: number }
  },
) {
  const duration = layout.frameEnds[layout.loopFrame - 1] ?? 0
  return { duration, ...gleamCycle(duration, layout.periods) }
}

// Cull the sweep and repeating particles independently. Keep both endpoints
// exact even when a display period doesn't divide the animation duration.
export function frameSchedule(
  {
    frameEnds: ends,
    loopFrame: split,
  }: { frameEnds: number[]; loopFrame: number },
  fps: number,
) {
  if (fps >= headerFps) {
    return {
      frameEnds: ends,
      loopFrame: split,
      source: (frame: number) => frame,
    }
  }
  const indices: number[] = []
  const frameEnds: number[] = []
  let loopFrame = 0
  for (const [first, end] of [
    [0, split],
    [split, ends.length],
  ] as const) {
    if (first === end) {
      continue
    }
    const start = ends[first - 1] ?? 0
    const duration = ends[end - 1]! - start
    const count = Math.min(
      end - first,
      Math.max(1, Math.round((duration * fps) / 1000)),
    )
    for (let i = 0; i < count; i++) {
      indices.push(first + Math.floor((i * (end - first)) / count))
      frameEnds.push(
        i + 1 === count ? ends[end - 1]! : start + ((i + 1) * duration) / count,
      )
    }
    if (end === split) {
      loopFrame = count
    }
  }
  return {
    frameEnds,
    loopFrame,
    source: (frame: number) => indices[frame] ?? frame,
  }
}

// Independent particle clocks can seek beyond the sampled tiles.
export function canCropSheet({
  shield,
  word,
}: {
  shield: number
  word: number
}) {
  return !shield || !word || shield === word
}

type SheetPatch = { prefix: string; end: number; suffix: string }
export function sheetPatch(
  crops: Array<SheetPatch & { rates: number[] }>,
  fps: number,
) {
  return crops.find(crop => crop.rates.includes(fps))
}

export function compactPng(sheet: string, compact: SheetPatch) {
  return (
    compact.prefix +
    sheet.slice(compact.prefix.length, compact.end) +
    compact.suffix
  )
}

export function spriteCrop(
  layout: {
    width: number
    height: number
    loopFrame: number
    loopWidth: number
    tileStarts: number[]
    sheetWidth: number
    gleamWidths?: number[]
    gleamOffsets?: number[]
  },
  frame: number,
) {
  // Each entry counts pixels across rows of tiles, not rows of pixels.
  // The resting logo occupies the top-left corner of both sheets.
  const start = frame < 0 ? 0 : layout.tileStarts[frame]!
  const loop = frame >= layout.loopFrame
  return {
    offset: loop ? 0 : (layout.gleamOffsets?.[frame] ?? 0),
    left: start % layout.sheetWidth,
    top: Math.floor(start / layout.sheetWidth) * layout.height,
    width:
      frame < 0
        ? layout.width
        : loop
          ? layout.loopWidth
          : (layout.gleamWidths?.[frame] ?? layout.width),
    height: layout.height,
  }
}

// Both tracks share a row of tiles. Read the faster track from an earlier
// tile when it wraps, even if the slower track is midway through its cycle.
export function particleCrops(
  layout: Parameters<typeof spriteCrop>[0] & {
    periods: { shield: number; word: number }
    loopStartMs: number | null
    frameEnds: number[]
  },
  elapsed: number,
) {
  const { frameEnds, loopStartMs, periods } = layout
  if (loopStartMs === null || elapsed < loopStartMs || canCropSheet(periods)) {
    return undefined
  }
  function crop(period: number) {
    const phase = loopStartMs! + ((elapsed - loopStartMs!) % period)
    const index = timedSpriteFrame(frameEnds, phase)
    return { ...spriteCrop(layout, index), index }
  }
  const shield = crop(periods.shield)
  const word = crop(periods.word)
  const split = shieldTileWidth(layout.width)
  return {
    shield: { ...shield, width: split },
    word: { ...word, left: word.left + split, width: layout.width - split },
  }
}

// The light mask and the tile it lights must use the same particle clock.
export function headerCrops(
  layout: Parameters<typeof particleCrops>[0] & { firstGleam: number },
  base: number,
  overlay: number,
  elapsed: number,
) {
  const tracks = particleCrops(layout, elapsed + (layout.loopStartMs ?? 0))
  return {
    shield: tracks?.shield ?? spriteCrop(layout, base),
    word: tracks?.word,
    shieldFrame: tracks?.shield.index ?? base,
    wordFrame: tracks?.word.index ?? base,
    gleam:
      overlay >= layout.firstGleam ? spriteCrop(layout, overlay) : undefined,
  }
}

// The PNG stores the light tiles first and the particle tiles second.
// They play concurrently. The offset in the sheet is not a playback delay.
export function headerLayers(
  ends: readonly number[],
  split: number,
  elapsed: number,
  gleamElapsed = elapsed,
) {
  const offset = ends[split - 1] ?? 0
  const duration = (ends.at(-1) ?? 0) - offset
  const particleTime = duration ? elapsed % duration : 0
  const phase = offset + particleTime
  const base = duration ? timedSpriteFrame(ends, phase) : -1
  // Pick the light at the start of the particle tick on every aligned
  // sweep. A late timer then uses the same pair as the cached frame.
  if (base >= split && gleamElapsed === particleTime && particleTime < offset) {
    gleamElapsed = ends[base - 1]! - offset + 0.001
  }
  const overlay =
    gleamElapsed < offset ? timedSpriteFrame(ends, gleamElapsed) : -1
  const delay =
    base >= 0
      ? ends[base]! - phase
      : overlay >= 0
        ? ends[overlay]! - gleamElapsed
        : 0
  return { base, overlay, delay }
}

// Each display owns its clock. Skip repeated samples, but restore the whole
// logo after a repaint, a rate change, or a stall that skipped the sweep end.
export function createHeaderPlayback() {
  let previousEnds: readonly number[] | undefined
  let previousBase = -1
  let previousOverlay = -1
  return function advance(
    { frameEnds, loopFrame }: HeaderSchedule,
    elapsed: number,
    phase = elapsed,
    force = false,
  ) {
    const { base, delay, overlay } = headerLayers(
      frameEnds,
      loopFrame,
      elapsed,
      phase,
    )
    const redraw =
      force ||
      frameEnds !== previousEnds ||
      (previousOverlay >= 0 && overlay < 0)
    const changed =
      redraw || base !== previousBase || overlay !== previousOverlay
    previousEnds = frameEnds
    previousBase = base
    previousOverlay = overlay
    return { base, overlay, delay, redraw, changed }
  }
}

export function timedSpriteFrame(
  ends: readonly number[],
  elapsed: number,
): number {
  if (elapsed < 0 || elapsed >= (ends.at(-1) ?? 0)) {
    return -1
  }
  let first = 0
  let last = ends.length - 1
  while (first < last) {
    const middle = (first + last) >>> 1
    if (elapsed < ends[middle]!) {
      last = middle
    } else {
      first = middle + 1
    }
  }
  return first
}

// Travel past both ends so the shield lights first and the final t fades to rest.
export function gleamPosition(elapsed: number): number {
  if (elapsed < 0 || elapsed >= gleamDuration) {
    return -Infinity
  }
  return (
    (elapsed / gleamDuration) * (headerColumns - 1 + 2 * gleamRadius) -
    gleamRadius
  )
}

export function gleamWeight(column: number, position: number): number {
  const distance = Math.abs(column - position)
  return distance < gleamRadius
    ? (1 + Math.cos((Math.PI * distance) / gleamRadius)) / 2
    : 0
}

// A violet edge makes the bright center visible on the pale wordmark.
export function gleamChannel(
  value: number,
  channel: number,
  weight: number,
  pale: boolean,
  colors: GleamColors,
): number {
  const peak = (pale ? colors.peak : colors.shield)[channel]!
  const edge = pale ? colors.edge[channel]! : peak
  const tinted = value + (edge - value) * weight
  const center = Math.max(0, (weight - 0.8) / 0.2)
  return Math.round(tinted + (peak - tinted) * center)
}

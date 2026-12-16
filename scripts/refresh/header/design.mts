import { autoFill, brushCell, fillAt, readBrush } from './brush.mts'
import { parseBlockWordmark, parseSextantShield } from './text-fallback.mts'

// These functions also run in the standalone editor. Coordinates use the official SVG's viewBox.
export const parts = ['word', 'bolt', 'shield'] as const
export type Part = (typeof parts)[number]
export const layouts = {
  official: { name: 'Official', scale: 1, gap: 1 },
  larger: { name: 'Larger shield', scale: 1.1, gap: 1 },
  tighter: { name: 'Tighter gap', scale: 1, gap: 0.75 },
}
export const dotSizeRange = { min: 25, max: 130 }

interface DotSettings {
  size: number
  taper: number
  edgeTaper?: number
  gapFill: number
  brush?: string
  placed?: Gap[]
}

export const outlineParts = ['shield', 'word'] as const
export const outlineAlignments = ['outward', 'center', 'inward'] as const
export const logoOutlinePurple = '#8c50ff'
export const logoOutlineWidth = {
  min: 0.1,
  max: 1.4,
  step: 0.02,
  default: 0.32,
} as const

export type OutlineAlignment = (typeof outlineAlignments)[number]
export type ShieldStyle = 'dotted' | 'solid' | 'rim'

export const particleSpeedRange = {
  min: 0.25,
  max: 2,
  step: 0.05,
  default: 1,
} as const

export interface ParticleSettings {
  agitation: number
  animate?: true
  gravity: number
  speed?: number
}

export interface Design {
  gleam?: Partial<Record<(typeof outlineParts)[number], number>>
  shieldOutline?: boolean
  shieldOutlineAlignment?: OutlineAlignment
  shieldOutlineColor?: string
  shieldOutlineWidth?: number
  shieldStyle?: ShieldStyle
  wordOutline?: boolean
  wordOutlineAlignment?: OutlineAlignment
  wordOutlineColor?: string
  wordOutlineWidth?: number
  wordStyle?: ShieldStyle
  layout: keyof typeof layouts
  blockFallback: string[]
  textShield: string[]
  particles: { shield: ParticleSettings; word: ParticleSettings }
  word: DotSettings
  bolt: DotSettings
  shield: DotSettings
}

// Older designs have no particle controls. Keep their motion at the midpoint.
function parseParticleSettings(input: ParticleSettings) {
  for (const key of ['agitation', 'gravity'] as const) {
    const value = input?.[key]
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(
        `Invalid particle ${key}: expected a fraction from 0 to 1`,
      )
    }
  }
  const speed = input.speed ?? particleSpeedRange.default
  if (
    !Number.isFinite(speed) ||
    speed < particleSpeedRange.min ||
    speed > particleSpeedRange.max
  ) {
    throw new Error('Invalid particle speed: expected a rate from 0.25 to 2')
  }
  return {
    agitation: input.agitation,
    ...(input.animate === true ? { animate: true as const } : {}),
    gravity: input.gravity,
    ...(speed === particleSpeedRange.default ? {} : { speed }),
  }
}

function parseParticles(
  input: Design['particles'] | ParticleSettings = {
    agitation: 0.5,
    gravity: 0.5,
  },
) {
  if (input && typeof input === 'object' && 'shield' in input) {
    return {
      shield: parseParticleSettings(input.shield),
      word: parseParticleSettings(input.word),
    }
  }
  const shared = parseParticleSettings(input)
  return { shield: shared, word: { ...shared } }
}

export function parseDesign(input: string): Design {
  const design = JSON.parse(input) as Omit<Design, 'particles'> & {
    particles?: Design['particles'] | ParticleSettings
    sextantShield?: unknown
  }
  if (
    !design ||
    typeof design.layout !== 'string' ||
    !Object.hasOwn(layouts, design.layout)
  ) {
    throw new Error('Unknown logo layout')
  }
  const outlines: Pick<
    Design,
    | 'shieldOutline'
    | 'shieldOutlineAlignment'
    | 'shieldOutlineColor'
    | 'shieldOutlineWidth'
    | 'wordOutline'
    | 'wordOutlineAlignment'
    | 'wordOutlineColor'
    | 'wordOutlineWidth'
  > = {}
  for (const part of outlineParts) {
    const enabledKey = `${part}Outline` as const
    const widthKey = `${part}OutlineWidth` as const
    const colorKey = `${part}OutlineColor` as const
    const alignmentKey = `${part}OutlineAlignment` as const
    const enabled = design[enabledKey]
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      throw new Error(`Invalid ${part} outline`)
    }
    const width = design[widthKey] ?? logoOutlineWidth.default
    if (
      !Number.isFinite(width) ||
      width < logoOutlineWidth.min ||
      width > logoOutlineWidth.max
    ) {
      throw new Error(`Invalid ${part} outline width`)
    }
    const color = design[colorKey]
    if (color !== undefined) {
      const normalized =
        typeof color === 'string' && normalizeOutlineColor(color)
      if (!normalized) {
        throw new Error(`Invalid ${part} outline color`)
      }
      outlines[colorKey] = normalized
    }
    const alignment = design[alignmentKey]
    if (alignment !== undefined) {
      if (!outlineAlignments.includes(alignment)) {
        throw new Error(`Invalid ${part} outline alignment`)
      }
      if (alignment !== 'center') {
        outlines[alignmentKey] = alignment
      }
    }
    if (enabled) {
      outlines[enabledKey] = true
    }
    if (width !== logoOutlineWidth.default) {
      outlines[widthKey] = width
    }
  }
  if (
    design.shieldStyle !== undefined &&
    !['dotted', 'solid', 'rim'].includes(design.shieldStyle)
  ) {
    throw new Error('Unknown shield style')
  }
  if (
    design.wordStyle !== undefined &&
    design.wordStyle !== 'dotted' &&
    design.wordStyle !== 'solid' &&
    design.wordStyle !== 'rim'
  ) {
    throw new Error('Unknown style for Letters')
  }
  for (const part of parts) {
    const settings = design[part]
    // Older designs used the shield taper slider for gap fill.
    if (
      settings &&
      typeof settings === 'object' &&
      settings.gapFill === undefined
    ) {
      settings.gapFill = part === 'shield' ? settings.taper : 0
      if (part === 'shield') {
        settings.taper = 0
      }
    }
    for (const [key, min, max] of [
      ['size', dotSizeRange.min, dotSizeRange.max],
      ['taper', 0, 100],
      ['gapFill', 0, 100],
    ] as const) {
      const value = design[part]?.[key]
      if (!Number.isInteger(value) || value < min || value > max) {
        throw new Error(`Invalid ${part} ${key}: expected ${min}–${max}`)
      }
    }
    if (
      settings.placed !== undefined &&
      (!Array.isArray(settings.placed) ||
        !settings.placed.every(
          dot =>
            dot &&
            Number.isFinite(dot.x) &&
            Number.isFinite(dot.y) &&
            Number.isFinite(dot.radius) &&
            dot.radius > 0 &&
            dot.radius <= 1 &&
            dot.x >= 0 &&
            dot.x < 95 &&
            dot.y >= 0 &&
            dot.y < 36,
        ))
    ) {
      throw new Error('Invalid placed dots')
    }
    if (settings.brush !== undefined) {
      readBrush(settings.brush)
    }
  }
  const shieldEdgeTaper = design.shield.edgeTaper ?? 0
  if (
    !Number.isInteger(shieldEdgeTaper) ||
    shieldEdgeTaper < 0 ||
    shieldEdgeTaper > 100
  ) {
    throw new Error('Invalid shield edge taper: expected 0–100')
  }
  const settings = (part: Part) => ({
    size: design[part].size,
    taper: design[part].taper,
    gapFill: design[part].gapFill,
    ...(design[part].placed?.length
      ? {
          placed: design[part].placed.map(({ radius, x, y }) => ({
            x,
            y,
            radius,
          })),
        }
      : {}),
    ...(design[part].brush === undefined ? {} : { brush: design[part].brush }),
  })
  const gleam: Design['gleam'] = {}
  if (design.gleam !== undefined) {
    if (
      !design.gleam ||
      typeof design.gleam !== 'object' ||
      Array.isArray(design.gleam)
    ) {
      throw new Error('Invalid logo gleam')
    }
    for (const part of outlineParts) {
      const rate = design.gleam[part]
      if (rate === undefined) {
        continue
      }
      if (!Number.isFinite(rate) || rate < 0.25 || rate > 1.5) {
        throw new Error(`Invalid ${part} gleam speed`)
      }
      gleam[part] = rate
    }
  }
  return {
    layout: design.layout,
    blockFallback: parseBlockWordmark(design.blockFallback),
    textShield: parseSextantShield(design.textShield ?? design.sextantShield),
    particles: parseParticles(design.particles),
    ...(design.gleam === undefined ? {} : { gleam }),
    ...outlines,
    ...(design.wordStyle && design.wordStyle !== 'dotted'
      ? { wordStyle: design.wordStyle }
      : {}),
    ...(design.shieldStyle && design.shieldStyle !== 'dotted'
      ? { shieldStyle: design.shieldStyle }
      : {}),
    word: settings('word'),
    bolt: settings('bolt'),
    shield: { ...settings('shield'), edgeTaper: shieldEdgeTaper },
  }
}

// Distances to the outside of each filled shape, sampled at 12 pixels per SVG unit.
export const density = 12
export interface Field {
  x: number
  y: number
  width: number
  height: number
  data: Uint16Array
}
interface Point {
  x: number
  y: number
  cutoutDepth?: number
}
export interface Dot extends Point {
  depth: number
}
interface Gap extends Point {
  radius: number
}
const referenceWordCount = 198

export function wordOffset(layout: Design['layout']) {
  const { gap, scale } = layouts[layout]
  // Official shield width, shield centerline, and distance to the S, in SVG units.
  return 19.226 * (scale - 1) + 7.44 * (gap - 1)
}

export function layoutTransforms(layout: Design['layout']) {
  const { scale } = layouts[layout]
  return {
    shield: `translate(0 ${18.36 * (1 - scale)}) scale(${scale})`,
    word: `translate(${wordOffset(layout)} 0)`,
  }
}

export function rimMinSpacing(radius: number) {
  return 2.04 * radius
}

// Follow the inset SVG contour from the crest to the shoulder, then down
// around the bowl. Pin the turn at the shoulder so a uniform pitch cannot
// round off the corner. Each sample has a matching dot on the other side.
export function fitShieldDots(
  field: Field,
  radius: number,
  outlineOnly = false,
): Dot[] {
  const center = field.width / 2
  const clearance = Math.ceil(radius * density * 8)
  const outline: Array<{ x: number; y: number; distance: number }> = []
  let shoulder = 0
  function append(x: number, y: number) {
    const last = outline.at(-1)
    const distance = last
      ? last.distance + Math.hypot(x - last.x, y - last.y)
      : 0
    outline.push({ x, y, distance })
    if (x > outline[shoulder]!.x) {
      shoulder = outline.length - 1
    }
  }
  for (let row = 0; row < field.height; row += 1) {
    const offset = row * field.width
    for (let col = field.width - 1; col >= Math.floor(center); col -= 1) {
      if (
        Math.min(
          field.data[offset + col]!,
          field.data[offset + field.width - 1 - col]!,
        ) < clearance
      ) {
        continue
      }
      if (!outline.length) {
        append(center, row + 0.5)
      }
      append(Math.max(center, col + 0.5), row + 0.5)
      break
    }
  }
  const last = outline.at(-1)!
  append(center, last.y)
  const dots: Dot[] = []
  function addPair(x: number, y: number) {
    const value = Math.min(
      field.data[Math.floor(y) * field.width + Math.floor(x)]!,
      field.data[Math.floor(y) * field.width + Math.floor(2 * center - x)]!,
    )
    const dot = {
      x: field.x + x / density,
      y: field.y + y / density,
      depth: value / (8 * density),
    }
    dots.push(dot)
    if (x > center) {
      dots.push({ ...dot, x: field.x + (2 * center - x) / density })
    }
  }
  // Pack each ridge using the full dot diameter. Arc length gives an upper
  // bound on the count; check the actual centers around the curved base.
  const minSpacing = rimMinSpacing(radius) * density
  for (const [start, end] of [
    [0, shoulder],
    [shoulder, outline.length - 1],
  ] as const) {
    const arc = outline[end]!.distance - outline[start]!.distance
    const halfStep = start === 0 ? 0 : 0.5
    const capacity = Math.floor(arc / minSpacing - halfStep)
    for (let steps = Math.max(1, capacity); steps >= 1; steps -= 1) {
      const spacing = arc / (steps + halfStep)
      const samples = []
      let previous = outline[start]!
      let next = start + 1
      for (let i = 1; i <= steps; i += 1) {
        const distance = outline[start]!.distance + spacing * i
        while (next < end && outline[next]!.distance < distance) {
          next += 1
        }
        const a = outline[next - 1]!,
          b = outline[next]!
        const t = (distance - a.distance) / (b.distance - a.distance || 1)
        const x = a.x + (b.x - a.x) * t
        const y = a.y + (b.y - a.y) * t
        if (Math.hypot(x - previous.x, y - previous.y) < minSpacing) {
          break
        }
        // The last two base dots share the remaining interval across the center.
        if (halfStep && i === steps && 2 * (x - center) < minSpacing) {
          break
        }
        samples.push({ x, y, distance })
        previous = samples[samples.length - 1]!
      }
      if (samples.length !== steps) {
        continue
      }
      if (start === 0) {
        addPair(center, outline[0]!.y)
      }
      for (const point of samples) {
        addPair(point.x, point.y)
      }
      break
    }
  }
  if (outlineOnly) {
    return dots
  }
  // Fill each horizontal span one pitch inside the rim. Fit whole intervals
  // between its ends so the curved base does not leave holes at the sides.
  const side = outline[shoulder]!
  const fillPitch = 2.28 * radius * density
  const rowStep = fillPitch
  for (
    let y = side.y - Math.floor((side.y - outline[0]!.y) / rowStep) * rowStep;
    y < last.y;
    y += rowStep
  ) {
    let right = side.x
    for (const edge of outline) {
      const dy = y - edge.y
      if (Math.abs(dy) < fillPitch) {
        right = Math.min(right, edge.x - Math.sqrt(fillPitch ** 2 - dy ** 2))
      }
    }
    if (right < center) {
      continue
    }
    const span = 2 * (right - center)
    const intervals = Math.min(
      Math.round(span / fillPitch),
      Math.floor(span / (2.04 * radius * density)),
    )
    if (intervals === 0) {
      addPair(center, y)
      continue
    }
    for (let i = intervals % 2; i <= intervals; i += 2) {
      addPair(center + (span * i) / (2 * intervals), y)
    }
  }
  return dots
}

// Center two columns on the bend so each tip can follow its own straight
// edge. The same lattice runs through both arms, including the narrow waist.
export function fitBoltDots(field: Field, radius: number): Dot[] {
  const pitch = 2.18 * radius * density
  const clearance = Math.ceil(0.4 * radius * density * 8)
  const dots: Dot[] = []
  const first = (extent: number) =>
    extent / 2 + (Math.ceil(-extent / (2 * pitch) - 0.5) + 0.5) * pitch
  const left = first(field.width)
  for (let y = first(field.height); y < field.height; y += pitch) {
    const row = Math.floor(y) * field.width
    for (let x = left; x < field.width; x += pitch) {
      const value = field.data[row + Math.floor(x)]!
      if (value >= clearance) {
        dots.push({
          x: field.x + x / density,
          y: field.y + y / density,
          depth: value / (8 * density),
        })
      }
    }
  }
  return dots
}

// Distance to the nearest occupied bolt pixel, within the range that matters
// to a shield dot. Beyond that range it keeps its full radius.
function boltDistance(dot: Pick<Dot, 'x' | 'y'>, range: number, bolt: Field) {
  const x = (dot.x - bolt.x) * density
  const y = (dot.y - bolt.y) * density
  const reach = range * density
  let nearest = Infinity
  for (
    let row = Math.max(0, Math.floor(y - reach));
    row < Math.min(bolt.height, Math.ceil(y + reach));
    row += 1
  ) {
    for (
      let col = Math.max(0, Math.floor(x - reach));
      col < Math.min(bolt.width, Math.ceil(x + reach));
      col += 1
    ) {
      if (bolt.data[row * bolt.width + col]) {
        nearest = Math.min(nearest, (col + 0.5 - x) ** 2 + (row + 0.5 - y) ** 2)
      }
    }
  }
  return Math.sqrt(nearest) / density
}

export function touchesBolt(
  dot: Pick<Dot, 'x' | 'y'>,
  radius: number,
  bolt: Field,
): boolean {
  return boltDistance(dot, radius, bolt) <= radius
}

// The narrow bolt and letter strokes have less room for supporting dots.
function minimumGapRatio(part: Part, alongBolt = false) {
  return part === 'shield' && !alongBolt ? 0.52 : 0.35
}

// Measure the empty space around the fixed dots. Fill the largest
// pockets first so a small circle cannot split a gap that fits a larger one.
export function fitGaps(
  part: Part,
  field: Field,
  dots: Array<Point & { radius?: number }>,
  radius: number,
  bolt?: Field,
  supportDots: Point[] = dots,
) {
  const { height, width } = field
  const r = radius * density
  const gutter = 0.14 * r
  const regularMinimum = minimumGapRatio(part) * r
  const minimum = minimumGapRatio(part, Boolean(bolt)) * r
  const space = new Float32Array(width * height)
  const candidates: number[] = []
  // A filler belongs between existing dots. A candidate outside their local
  // outline is a bump, even when the SVG has enough ink to fit a circle.
  const supportRange = 3.3 * radius
  const columns = Math.ceil(width / (density * supportRange)) + 2
  const nearby = new Map<number, Point[]>()
  const cell = (x: number, y: number) =>
    Math.floor((y - field.y) / supportRange) * columns +
    Math.floor((x - field.x) / supportRange)
  for (const dot of supportDots) {
    const key = cell(dot.x, dot.y)
    const bucket = nearby.get(key)
    if (bucket) {
      bucket.push(dot)
    } else {
      nearby.set(key, [dot])
    }
  }
  function isBetweenDots(x: number, y: number) {
    const key = cell(x, y)
    const angles = []
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const bucket = nearby.get(key + dy * columns + dx)
        if (!bucket) {
          continue
        }
        for (const dot of bucket) {
          if ((dot.x - x) ** 2 + (dot.y - y) ** 2 <= supportRange ** 2) {
            angles.push(Math.atan2(dot.y - y, dot.x - x))
          }
        }
      }
    }
    // A gap larger than half a turn means all neighbors lie on one side.
    if (angles.length < 2) {
      return false
    }
    angles.sort((a, b) => a - b)
    let previous = angles[angles.length - 1]! - 2 * Math.PI
    for (const angle of angles) {
      if (angle - previous > Math.PI + 1e-8) {
        return false
      }
      previous = angle
    }
    return true
  }
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col
      const mirror = row * width + width - 1 - col
      const depth =
        part === 'shield'
          ? Math.min(field.data[i]!, field.data[mirror]!)
          : field.data[i]!
      space[i] = Math.min(r, depth / 8 - 0.5)
    }
  }

  // Only pixels within one more full radius can hold a circle we affect.
  function reserve(x: number, y: number, occupied: number) {
    const reach = occupied + r + gutter
    for (
      let row = Math.max(0, Math.ceil(y - reach));
      row <= Math.min(height - 1, y + reach);
      row += 1
    ) {
      for (
        let col = Math.max(0, Math.ceil(x - reach));
        col <= Math.min(width - 1, x + reach);
        col += 1
      ) {
        const i = row * width + col
        if (space[i]! >= minimum) {
          space[i] = Math.min(
            space[i]!,
            Math.hypot(col - x, row - y) - occupied - gutter,
          )
        }
      }
    }
  }
  for (const dot of dots) {
    reserve(
      (dot.x - field.x) * density - 0.5,
      (dot.y - field.y) * density - 0.5,
      (dot.radius ?? radius) * density,
    )
  }
  if (bolt) {
    const dx = Math.round((bolt.x - field.x) * density)
    const dy = Math.round((bolt.y - field.y) * density)
    for (let row = 1; row < bolt.height - 1; row += 1) {
      for (let col = 1; col < bolt.width - 1; col += 1) {
        const depth = bolt.data[row * bolt.width + col]!
        if (depth) {
          space[(row + dy) * width + col + dx] = 0
          if (depth <= 11) {
            reserve(col + dx, row + dy, Math.SQRT1_2)
          }
        }
      }
    }
  }
  for (let i = 0; i < space.length; i += 1) {
    if (space[i]! >= minimum) {
      candidates.push(i)
    }
  }
  candidates.sort((a, b) => space[b]! - space[a]! || a - b)
  const gaps = []
  for (const i of candidates) {
    const available = space[i]!
    if (available < minimum) {
      continue
    }
    const x = i % width
    const y = Math.floor(i / width)
    const cx = field.x + (x + 0.5) / density
    const cy = field.y + (y + 0.5) / density
    // The narrow border around the cutout can hold smaller purple circles.
    // Keep normal spacing elsewhere, including the shield's outside edge.
    if (
      available < regularMinimum &&
      bolt &&
      boltDistance({ x: cx, y: cy }, radius + available / density, bolt) >
        radius + available / density
    ) {
      continue
    }
    if (!isBetweenDots(cx, cy)) {
      continue
    }
    gaps.push({
      x: cx,
      y: cy,
      radius: available / density,
    })
    reserve(x, y, available)
  }
  return gaps
}

export function dotRadius(part: Part, size: number, layout: Design['layout']) {
  return 0.635 * (size / 100 / (part === 'word' ? 1 : layouts[layout].scale))
}

export function fitDots(
  field: Field,
  part: Part,
  size: number,
  layout: Design['layout'] = 'official',
  boltCutout?: Field,
): {
  dots: Dot[]
  radius: number
  gaps: Gap[]
  fitTaperGaps?: (taper: number) => Gap[]
} {
  // Compensate for the shield transform so equal slider values render at equal diameters.
  const radius = dotRadius(part, size, layout)
  if (part === 'bolt') {
    const dots = fitBoltDots(field, radius)
    return { dots, radius, gaps: fitGaps(part, field, dots, radius) }
  }
  if (part === 'shield') {
    const base = fitShieldDots(field, radius)
    // Measure taper from the bolt cutout. The shield's outside contour stays full size.
    const cutoutDepth = (dot: Pick<Dot, 'x' | 'y'>, r: number) =>
      boltCutout ? boltDistance(dot, r + 2 * radius, boltCutout) - r : Infinity
    const dots = boltCutout
      ? base
          .map(dot => ({ ...dot, cutoutDepth: cutoutDepth(dot, radius) }))
          .filter(dot => dot.cutoutDepth > 0)
      : base
    // The complete shield grid defines its outline. Cutting out the bolt
    // removes occupied dots, but the surrounding pockets are still inside it.
    const gaps = fitGaps(part, field, dots, radius, boltCutout, base).map(
      dot => ({
        ...dot,
        cutoutDepth: cutoutDepth(dot, dot.radius),
      }),
    )
    if (!boltCutout) {
      return { dots, radius, gaps }
    }
    // At high fill, pack the space that inner taper opens around the bolt.
    // Reserve every existing filler so increasing the fill keeps its position.
    let cachedTaperGaps: { taper: number; gaps: Gap[] } | undefined
    function fitTaperGaps(taper: number) {
      if (cachedTaperGaps?.taper === taper) {
        return cachedTaperGaps.gaps
      }
      const occupied = [...dots, ...gaps].map(dot => ({
        x: dot.x,
        y: dot.y,
        radius: Math.min(
          'radius' in dot ? dot.radius : radius,
          taperedRadius(radius, taper, dot.cutoutDepth ?? Infinity),
        ),
      }))
      const sites = fitGaps(part, field, occupied, radius, boltCutout, base)
      cachedTaperGaps = { taper, gaps: sites }
      return sites
    }
    return { dots, radius, gaps, fitTaperGaps }
  }
  const { dots } = fitWordGrid(field, size, radius)
  return { dots, radius, gaps: fitGaps('word', field, dots, radius) }
}

function fitWordGrid(field: Field, size: number, radius: number) {
  const scale = size / 100
  // Below half size, scale spacing linearly so the smallest circles still have a gap.
  const target = Math.round(
    referenceWordCount / (scale ** 2 * Math.sqrt(Math.max(0.5, scale))),
  )
  let area = 0
  for (const depth of field.data) {
    if (depth > 0) {
      area += 1
    }
  }
  const ideal = Math.sqrt(area / target)
  let bestPitch = 0
  let best: Dot[] = []
  let bestCost = Infinity
  const spans: Array<[number, number] | undefined> = []
  const inkColumns = new Uint8Array(field.width)
  let top = field.height,
    bottom = 0
  for (let y = 0; y < field.height; y++) {
    let left = field.width,
      right = -1
    for (let x = 0; x < field.width; x++) {
      if (field.data[y * field.width + x]! > 0) {
        inkColumns[x] = 1
        left = Math.min(left, x)
        right = x
      }
    }
    if (right >= left) {
      spans[y] = [left, right]
      top = Math.min(top, y)
      bottom = y + 1
    }
  }
  // Favor grids that leave a blank column in the SVG's gaps between letters.
  const letterGaps: Array<[number, number]> = []
  let start = 0
  for (let x = 1; x < inkColumns.length; x += 1) {
    if (inkColumns[x - 1] && !inkColumns[x]) {
      start = x
    } else if (start && inkColumns[x]) {
      letterGaps.push([start, x])
      start = 0
    }
  }
  // Add whole twelfths for lettering, including the original six half-step positions.
  const horizontalPhases = letterGaps.length ? 12 : 6
  let fewestBridgedGaps = Infinity
  for (const factor of [1, 0.98, 1.02, 0.96, 1.04]) {
    const pitch = Math.max(ideal * factor, 2.04 * radius * density)
    for (let iy = 0; iy < 6; iy++) {
      for (let ix = 0; ix < horizontalPhases; ix++) {
        const dots: Dot[] = []
        const origin =
          ((ix + (letterGaps.length ? 1 : 0.5)) * pitch) / horizontalPhases
        const bridgedGaps = letterGaps.filter(([left, right]) => {
          const column = origin + Math.ceil((left - origin) / pitch) * pitch
          return column >= right
        }).length
        if (bridgedGaps > fewestBridgedGaps) {
          continue
        }
        let previous: [number, number, number] | undefined
        let firstY = 0
        for (let y = top + ((iy + 0.5) * pitch) / 6; y < bottom; y += pitch) {
          const span = spans[Math.floor(y)]
          if (!span) {
            continue
          }
          const left = Math.ceil((span[0] - origin) / pitch),
            right = Math.ceil((span[1] + 1 - origin) / pitch) - 1
          if (left > right) {
            continue
          }
          if (!previous) {
            firstY = y
          }
          previous = [left, right, y]
          for (let i = left; i <= right; i++) {
            const x = origin + i * pitch
            const value =
              field.data[Math.floor(y) * field.width + Math.floor(x)]!
            if (!value) {
              continue
            }
            const dot = {
              x: field.x + x / density,
              y: field.y + y / density,
              depth: value / (density * 8),
            }
            dots.push(dot)
          }
        }
        if (!dots.length || !previous) {
          continue
        }
        const ends =
          ((firstY - top) / pitch) ** 2 + ((bottom - previous[2]) / pitch) ** 2
        const cost =
          Math.abs(dots.length - target) * 2 + ends + Math.abs(1 - factor)
        if (bridgedGaps < fewestBridgedGaps || cost < bestCost) {
          fewestBridgedGaps = bridgedGaps
          bestCost = cost
          bestPitch = pitch / density
          best = dots
        }
      }
    }
  }
  if (!best.length) {
    throw new Error('No connected dot grid for word')
  }
  // A shallow sample sticking out alone from a straight run is a raster
  // artifact. Keep genuine tips, corners, and runs of two or more edge dots.
  const key = (x: number, y: number) =>
    Math.round((x - best[0]!.x) / bestPitch) +
    ',' +
    Math.round((y - best[0]!.y) / bestPitch)
  const cells = new Set(best.map(dot => key(dot.x, dot.y)))
  const dots = best.filter(dot => {
    if (dot.depth >= radius * 0.6) {
      return true
    }
    const neighbors: Point[] = []
    for (let y = -1; y <= 1; y += 1) {
      for (let x = -1; x <= 1; x += 1) {
        if (
          (x || y) &&
          cells.has(key(dot.x + x * bestPitch, dot.y + y * bestPitch))
        ) {
          neighbors.push({ x, y })
        }
      }
    }
    // Exactly three neighbors along a single side form the straight run.
    return (
      neighbors.length !== 3 ||
      !(
        neighbors.every(n => n.x === neighbors[0]!.x) ||
        neighbors.every(n => n.y === neighbors[0]!.y)
      )
    )
  })
  return { dots, pitch: bestPitch }
}

export function taperedRadius(
  radius: number,
  taper: number,
  depth: number,
  band = 2 * radius,
) {
  const edge = band > 0 ? Math.max(0, 1 - depth / band) : 0
  return radius * (1 - ((0.65 * taper) / 100) * edge)
}

// A painted dot uses the shape's regular dot as its reference diameter.
export function paintRadius(radius: number, percent: number) {
  return (radius * percent) / 100
}

function gapCapacity(dot: Gap, radius: number, taper: number) {
  return Math.min(
    dot.radius,
    taperedRadius(radius, taper, dot.cutoutDepth ?? Infinity),
  )
}

function fitsGap(target: number, capacity: number) {
  // The clearance field stores float32 radii.
  return target <= capacity + 1e-7
}

// Preview and paint must agree even when two gaps share a brush cell.
export function brushGapPlan(
  grid: ReturnType<typeof fitDots>,
  taper: number,
  percent: number,
) {
  const radius = paintRadius(grid.radius, percent)
  const sites =
    taper && grid.fitTaperGaps
      ? grid.gaps.concat(grid.fitTaperGaps(taper))
      : grid.gaps
  const blocked = new Set<number>()
  for (const dot of sites) {
    if (!fitsGap(radius, gapCapacity(dot, grid.radius, taper))) {
      blocked.add(brushCell(dot.x, dot.y))
    }
  }
  return { sites, radius, blocked }
}

export function dotSvg(
  part: Part,
  x: number,
  y: number,
  r: number,
  color?: string,
) {
  const t = Math.min(1, Math.max(0, x / 19.226))
  const fill =
    color ??
    (part === 'shield'
      ? `rgb(${Math.round(255 - 115 * t)},${Math.round(
          80 * t,
        )},${Math.round(170 + 85 * t)})`
      : part === 'bolt'
        ? '#fff'
        : '#f7f3ef')
  return `<circle cx="${x.toFixed(3)}" cy="${y.toFixed(3)}" r="${r.toFixed(
    3,
  )}" fill="${fill}"/>`
}

export function renderShieldGradient() {
  return `<linearGradient id="particle-shield-color" gradientUnits="userSpaceOnUse" x1="0" x2="19.226"><stop stop-color="#ff00aa"/><stop offset="1" stop-color="${logoOutlinePurple}"/></linearGradient>`
}

export function renderWordOutlineGradient(word: Field) {
  return `<linearGradient id="word-outline-gradient" href="#particle-shield-color" x1="${word.x}" x2="${word.x + word.width / density}"/>`
}

export function normalizeOutlineColor(input: string) {
  const hex = input.startsWith('#') ? input : '#' + input
  return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : undefined
}

export function logoOutlineStroke(
  part: (typeof outlineParts)[number],
  color?: string,
) {
  return (
    color ??
    (part === 'shield'
      ? 'url(#particle-shield-color)'
      : 'url(#word-outline-gradient)')
  )
}

type OutlinePart = (typeof outlineParts)[number]

function outlineShape(part: OutlinePart) {
  return part === 'shield' ? 'shield-contour' : 'ref-word'
}

export function renderLogoOutlineMask(
  part: OutlinePart,
  alignment: Exclude<OutlineAlignment, 'center'>,
) {
  const bounds = 'x="-2" y="-2" width="100" height="40"'
  const outward = alignment === 'outward'
  const backdrop = outward ? `<rect ${bounds} fill="white"/>` : ''
  return `<mask id="${part}-outline-${alignment}" maskUnits="userSpaceOnUse" ${bounds}>${backdrop}<use href="#${outlineShape(part)}" fill="${outward ? 'black' : 'white'}"/></mask>`
}

export function logoOutlineGeometry(
  part: OutlinePart,
  width: number,
  alignment: OutlineAlignment = 'center',
) {
  // A centered stroke paints half its width on either side of the contour.
  return alignment === 'center'
    ? { width, mask: undefined }
    : { width: width * 2, mask: `url(#${part}-outline-${alignment})` }
}

export function renderLogoOutline(
  part: OutlinePart,
  width: number = logoOutlineWidth.default,
  color?: string,
  alignment?: OutlineAlignment,
) {
  const geometry = logoOutlineGeometry(part, width, alignment)
  const mask = geometry.mask ? ` mask="${geometry.mask}"` : ''
  return `<use href="#${outlineShape(part)}" fill="none" stroke="${logoOutlineStroke(part, color)}" stroke-width="${geometry.width}" stroke-linejoin="round"${mask}/>`
}

// Sample the edge on a square grid like the lettering. Tiny outer dots grow
// toward the solid center. The same mask reveals the original shield gradient.
export function renderVectorShield(
  style: 'solid' | 'rim',
  field: Field,
  radius: number,
  id: string,
  taper = 0,
) {
  if (style === 'solid') {
    return '<use href="#vector-shield"/>'
  }
  return `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="-1" y="0" width="22" height="36" fill="white">${renderShieldRim(field, radius, taper)}<use href="#vector-bolt"/></mask></defs><use href="#vector-shield" mask="url(#${id})"/>`
}

export function shieldRimPitch(radius: number) {
  return radius * 2.4
}

export function shieldRimInset(radius: number) {
  return shieldRimPitch(radius) * 1.9
}

export function shieldGrid(
  field: Field,
  radius: number,
  radiusAt: (depth: number, x: number, y: number) => number,
) {
  const pitch = shieldRimPitch(radius)
  const step = pitch * density
  const middle = field.width / 2
  const columns = Math.floor(middle / step)
  const dots: Array<Dot & { radius: number }> = []
  for (let y = 1.5 + radius * density; y < field.height; y += step) {
    const row = Math.floor(y) * field.width
    for (let col = -columns; col <= columns; col++) {
      const x = middle + col * step
      const depth =
        Math.min(
          field.data[row + Math.floor(x)]!,
          field.data[row + Math.floor(2 * middle - x)]!,
        ) /
        (8 * density)
      const cx = field.x + x / density
      const cy = field.y + y / density
      const r = radiusAt(depth, cx, cy)
      if (r <= 0) {
        continue
      }
      dots.push({ x: cx, y: cy, radius: r, depth })
    }
  }
  return dots
}

export function shieldRimDots(field: Field, radius: number, taper = 0) {
  const pitch = shieldRimPitch(radius)
  const inset = shieldRimInset(radius)
  return shieldGrid(field, radius, depth => {
    if (depth < pitch * 0.25 || depth > inset + radius) {
      return 0
    }
    const size = Math.min(depth, pitch * 0.74, pitch * 0.22 + depth * 0.19)
    return taperedRadius(size, taper, depth, pitch)
  })
}

export function renderMaskDots(dots: Gap[]) {
  return dots
    .map(
      dot =>
        `<circle cx="${dot.x.toFixed(3)}" cy="${dot.y.toFixed(3)}" r="${dot.radius.toFixed(3)}"/>`,
    )
    .join('')
}

// Measure the direction from a grid point to the nearest empty sample.
// Empty samples inside letters also produce outward paths into their counters.
export function wordEdgeNormal(field: Field, dot: Dot, exterior?: Uint8Array) {
  const x = (dot.x - field.x) * density
  const y = (dot.y - field.y) * density
  const range = dot.depth * density * 1.2 + 2
  let nearest = Infinity
  let nearestCell = -1
  let dx = 0
  let dy = 0
  for (
    let row = Math.max(0, Math.floor(y - range));
    row < Math.min(field.height, Math.ceil(y + range));
    row++
  ) {
    for (
      let col = Math.max(0, Math.floor(x - range));
      col < Math.min(field.width, Math.ceil(x + range));
      col++
    ) {
      if (field.data[row * field.width + col]) {
        continue
      }
      const offsetX = col + 0.5 - x
      const offsetY = row + 0.5 - y
      const distance = offsetX ** 2 + offsetY ** 2
      if (distance < nearest) {
        nearest = distance
        nearestCell = row * field.width + col
        dx = offsetX
        dy = offsetY
      }
    }
  }
  const length = Math.hypot(dx, dy)
  return length > 0 && (!exterior || exterior[nearestCell])
    ? { nx: dx / length, ny: dy / length }
    : undefined
}

export function wordRimDots(
  field: Field,
  size: number,
  taper: number,
  exterior?: Uint8Array,
) {
  const radius = dotRadius('word', size, 'official')
  const { dots } = fitWordGrid(field, size, radius)
  const edge: Array<Gap & { nx: number; ny: number }> = []
  for (const dot of dots) {
    if (dot.depth > 2 * radius) {
      continue
    }
    const normal = wordEdgeNormal(field, dot, exterior)
    if (normal) {
      edge.push({
        x: dot.x,
        y: dot.y,
        radius: taperedRadius(radius, taper, dot.depth),
        ...normal,
      })
    }
  }
  return edge
}

export const wordRimBleed = 0.48
export const wordRimParticleColor = '#ded8e8'

export const wordRimCoreStroke = 0.55

export function renderWordRimCore(stroke = wordRimCoreStroke) {
  // Inset the strokes just enough to leave room for the rim particles.
  return `<use href="#ref-word" stroke="black" stroke-width="${stroke}" stroke-linejoin="round"/>`
}

export function dottedWordParticleDots(field: Field, dots: Gap[]) {
  return dots.map(dot => {
    const col = Math.floor((dot.x - field.x) * density)
    const row = Math.floor((dot.y - field.y) * density)
    const depth = (field.data[row * field.width + col] ?? 0) / (8 * density)
    const normal = wordEdgeNormal(field, { ...dot, depth })
    return { ...dot, ...(normal ?? { nx: 0, ny: -1 }) }
  })
}

export function renderSolidLetters(gleam = false) {
  const highlight = gleam
    ? '<use href="#ref-word" fill="url(#word-gleam)"/>'
    : ''
  return `<use href="#ref-word" fill="#f7f3ef"/>${highlight}`
}

export function renderWordRim(
  field: Field,
  size: number,
  dots: Gap[],
  gleam = false,
  coreStroke = wordRimCoreStroke,
) {
  const radius = dotRadius('word', size, 'official')
  const margin = 4 * radius
  const bounds = `x="${field.x - margin}" y="${field.y - margin}" width="${field.width / density + 2 * margin}" height="${field.height / density + 2 * margin}"`
  const highlight = gleam ? `<rect ${bounds} fill="url(#word-gleam)"/>` : ''
  const rim = dots
    .map(({ radius: r, x, y }) => dotSvg('word', x, y, r, wordRimParticleColor))
    .join('')
  return `<defs><mask id="word-rim-mask" maskUnits="userSpaceOnUse" ${bounds} fill="white">${renderWordRimCore(coreStroke)}</mask></defs>
    <g mask="url(#word-rim-mask)"><rect ${bounds} fill="#f7f3ef"/>${highlight}</g>
    <g id="word-rim-dots">${rim}</g>`
}

export function renderShieldRimDots(field: Field, radius: number, taper = 0) {
  return renderMaskDots(shieldRimDots(field, radius, taper))
}

export function renderShieldRim(field: Field, radius: number, taper = 0) {
  return `<use href="#shield-contour" stroke="black" stroke-width="${2 * shieldRimInset(radius)}" stroke-linejoin="round"/>${renderShieldRimDots(field, radius, taper)}`
}

// Manual paint on the shield follows the visible dots of both colors.
// The outside shield contour still bounds the whole circle.
export function canPlaceDot(dot: Gap, field: Field, occupied: Gap[]) {
  const x = Math.floor((dot.x - field.x) * density)
  const y = Math.floor((dot.y - field.y) * density)
  if (
    x < 0 ||
    y < 0 ||
    x >= field.width ||
    y >= field.height ||
    field.data[y * field.width + x]! / (8 * density) < dot.radius
  ) {
    return false
  }
  return occupied.every(
    other =>
      (dot.x - other.x) ** 2 + (dot.y - other.y) ** 2 >=
      (dot.radius + other.radius + 0.025) ** 2,
  )
}

export function renderPlacedDots(
  part: Part,
  placed: Gap[],
  field: Field,
  occupied: Gap[],
) {
  let svg = ''
  for (const dot of placed) {
    if (canPlaceDot(dot, field, occupied)) {
      occupied.push(dot)
      svg += dotSvg(part, dot.x, dot.y, dot.radius)
    }
  }
  return svg
}

export function renderDots(
  part: Part,
  grid: ReturnType<typeof fitDots>,
  taper: number,
  gapFill = 0,
  brush?: string,
  occupied?: Gap[],
  edgeTaper = 0,
) {
  const { dots, radius } = grid
  let edgeDepth = 0
  let band = 2 * radius
  if (part === 'bolt') {
    // Taper from the shallowest occupied bolt dot to its full-size core.
    let deepest = 0
    edgeDepth = Infinity
    for (const { depth } of dots) {
      edgeDepth = Math.min(edgeDepth, depth)
      deepest = Math.max(deepest, depth)
    }
    band = Math.min(band, deepest - edgeDepth)
  }
  function circle(x: number, y: number, r: number) {
    occupied?.push({ x, y, radius: r })
    return dotSvg(part, x, y, r)
  }
  const base = dots
    .map(dot =>
      circle(
        dot.x,
        dot.y,
        Math.min(
          taperedRadius(
            radius,
            taper,
            part === 'shield'
              ? (dot.cutoutDepth ?? Infinity)
              : dot.depth - edgeDepth,
            band,
          ),
          taperedRadius(radius, edgeTaper, dot.depth, band),
        ),
      ),
    )
    .join('')
  if (!gapFill && brush === undefined) {
    return base
  }
  const mask = brush === undefined ? undefined : readBrush(brush)
  const largest =
    part !== 'shield' && grid.gaps.length ? grid.gaps[0]!.radius : radius
  const extraMinimum =
    radius * (1 - ((1 - minimumGapRatio(part, true)) * (gapFill - 75)) / 25)
  function gapCircle(dot: Gap, naturalRadius: number, automatic: boolean) {
    const size = mask ? fillAt(mask, dot.x, dot.y) : autoFill
    if (size === autoFill) {
      return automatic ? circle(dot.x, dot.y, naturalRadius) : ''
    }
    if (size > autoFill) {
      return circle(dot.x, dot.y, (naturalRadius * (size - autoFill)) / 100)
    }
    const target = paintRadius(radius, size)
    return target && fitsGap(target, naturalRadius)
      ? circle(dot.x, dot.y, target)
      : ''
  }
  const gaps = grid.gaps.map(dot => {
    const depth = dot.cutoutDepth ?? Infinity
    const smallest = radius * minimumGapRatio(part, depth <= radius)
    const automatic =
      gapFill > 0 &&
      dot.radius >= largest - ((largest - smallest) * gapFill) / 100
    return gapCircle(dot, gapCapacity(dot, radius, taper), automatic)
  })
  if (taper && (gapFill > 75 || mask)) {
    for (const dot of grid.fitTaperGaps?.(taper) ?? []) {
      gaps.push(
        gapCircle(dot, dot.radius, gapFill > 75 && dot.radius >= extraMinimum),
      )
    }
  }
  return base + gaps.join('')
}

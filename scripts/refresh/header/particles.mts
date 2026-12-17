import {
  density,
  dotRadius,
  dottedWordParticleDots,
  fitDots,
  fitShieldDots,
  renderDots,
  rimMinSpacing,
  shieldGrid,
  shieldRimInset,
  shieldRimPitch,
  taperedRadius,
  touchesBolt,
  wordRimBleed,
  wordRimDots,
} from './design.mts'
import {
  particleAge,
  particleOpacity,
  particleRadiusAt,
} from '../../../src/utils/terminal/header/particle-sample.mts'

import type { Design, Field, ParticleSettings } from './design.mts'

interface Particle {
  x: number
  y: number
  radius: number
}

interface Track extends Particle {
  dx: number
  dy: number
  delay: number
  fade: number
}

// Narrow the notches as dots get smaller. Otherwise whole groups
// of neighboring dots shrink and recede together, leaving deep dips.
function rimTexture(dx: number, dy: number, spacing: number) {
  const angle = Math.atan2(Math.abs(dx), -dy) / Math.min(1, spacing)
  const notch = -(Math.cos(12 * angle) + Math.cos(19 * angle)) / 2
  const grain = Math.sin(37 * angle) * Math.cos(7 * angle)
  return { grain, notch: Math.max(0, notch) }
}

// Offset each dot across the ray, then tilt its path. Paired dots stay on
// opposite sides, so the next one never follows directly behind the first.
function spreadTrack(
  track: Track,
  side: -1 | 1,
  radius: number,
  scatterStrength: number,
  jitter: () => number,
) {
  const length = Math.hypot(track.dx, track.dy)
  const ux = track.dx / length
  const uy = track.dy / length
  const tilt = jitter() * radius * scatterStrength
  const across = side * radius * 0.55 + tilt
  const along = jitter() * radius * 0.6 * Math.min(1, scatterStrength)
  // Mirror the sideways deviation about the midpoint of the path.
  track.x += ux * along - uy * across
  track.y += uy * along + ux * across
  track.dx += 2 * uy * tilt - ux * along
  track.dy -= 2 * ux * tilt + uy * along
}

// Start on the same inset around the shoulders and the rounded tip.
function rimStart(field: Field, dx: number, dy: number, depth: number) {
  let inner = 0
  let outer = 1
  const length = Math.hypot(dx, dy) * density
  while ((outer - inner) * length > 0.5) {
    const t = (inner + outer) / 2
    const col = Math.floor(field.width / 2 + dx * density * t)
    const row = Math.floor(field.height / 2 + dy * density * t)
    if (field.data[row * field.width + col]! >= depth * 8 * density) {
      inner = t
    } else {
      outer = t
    }
  }
  return inner
}

// Space the starts evenly after sorting by the desired launch order.
// Half a cycle separates partners. Each fade ends as another begins.
function stagger<T extends { delay: number }>(dots: T[]) {
  dots.sort((a, b) => a.delay - b.delay)
  const count = dots.length * 2
  const fade = Math.max(1, Math.round(count * 0.15)) / Math.max(1, count)
  return Array.from({ length: count }, (_, i) => ({
    ...dots[i % dots.length]!,
    delay: (i + 0.5) / count,
    fade,
  }))
}

function particleMotion({ agitation, gravity }: ParticleSettings) {
  // Give the upper half of each slider more range while preserving the midpoint.
  const reach = 1.25 - gravity / 2 - 0.53 * Math.max(0, 2 * gravity - 1)
  const scatter = 2 * agitation + 4 * Math.max(0, 2 * agitation - 1)
  return { reach, scatter }
}

function particleJitter() {
  let seed = 47
  return () => {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647 - 0.5
  }
}

function tiltDottedTrack(track: Track, tilt: number, reach: number) {
  const { dx, dy } = track
  track.dx = (dx - dy * tilt) * reach
  track.dy = (dy + dx * tilt) * reach
}

// The padded field connects the background around the letters. The enclosed
// counters stay disconnected and keep their clean edges.
const exteriorCache = new WeakMap<Field, Uint8Array>()

export function wordExterior(field: Field) {
  const cached = exteriorCache.get(field)
  if (cached) {
    return cached
  }
  const { data, width } = field
  const exterior = new Uint8Array(data.length)
  const queue = new Int32Array(data.length)
  let count = 1
  exterior[0] = 1
  function add(index: number) {
    if (data[index] === 0 && !exterior[index]) {
      exterior[index] = 1
      queue[count++] = index
    }
  }
  for (let i = 0; i < count; i++) {
    const index = queue[i]!
    const col = index % width
    if (col > 0) {
      add(index - 1)
    }
    if (col < width - 1) {
      add(index + 1)
    }
    add(index - width)
    add(index + width)
  }
  exteriorCache.set(field, exterior)
  return exterior
}

export function fitWordRimParticles(field: Field, size: number, taper: number) {
  const radius = dotRadius('word', size, 'official')
  const jitter = particleJitter()
  // Sample the contour more finely than the resting dot diameter. The
  // spacing check below sets the same nominal gap as the shield rim.
  const samplingScale = 0.84
  const candidates = wordRimDots(
    field,
    size * samplingScale,
    taper,
    wordExterior(field),
  ).map(dot => {
    // Sample closer to the contour and break the grid along its tangent.
    const side = jitter() * radius
    const reach = radius * (0.35 + jitter() * 0.65)
    const fit = fitRestingParticle(
      field,
      {
        x: dot.x + dot.nx * reach - dot.ny * side,
        y: dot.y + dot.ny * reach + dot.nx * side,
        radius: (dot.radius / samplingScale) * (0.9 + jitter() * 0.44),
      },
      wordRimBleed,
    )
    return { dot: { ...fit, nx: dot.nx, ny: dot.ny }, priority: jitter() }
  })
  candidates.sort((a, b) => a.priority - b.priority)
  const spacing = rimMinSpacing(radius)
  const columns = Math.ceil(field.width / (density * spacing)) + 2
  type RimDot = (typeof candidates)[number]['dot']
  const cells = new Map<number, RimDot[]>()
  const dots: RimDot[] = []
  for (const { dot } of candidates) {
    const row = Math.floor((dot.y - field.y) / spacing)
    const col = Math.floor((dot.x - field.x) / spacing)
    const key = row * columns + col
    let clear = dot.radius > radius * 0.24
    for (let dy = -1; clear && dy <= 1; dy++) {
      for (let dx = -1; clear && dx <= 1; dx++) {
        const nearby = cells.get(key + dy * columns + dx)
        clear = !nearby?.some(
          other =>
            (dot.x - other.x) ** 2 + (dot.y - other.y) ** 2 < spacing ** 2,
        )
      }
    }
    if (clear) {
      const bucket = cells.get(key)
      if (bucket) {
        bucket.push(dot)
      } else {
        cells.set(key, [dot])
      }
      dots.push(dot)
    }
  }
  return dots
}

export function wordParticleTracks(
  dots: ReturnType<typeof wordRimDots>,
  settings: ParticleSettings,
  layer: 'rim' | 'core' = 'rim',
) {
  const { reach, scatter } = particleMotion(settings)
  const jitter = particleJitter()
  const rim = layer === 'rim'
  // Leave enough travel to read the motion along thin strokes at full gravity.
  // The contour still limits how far each circle can reach.
  const travel = (rim ? reach + settings.gravity * 0.16 : reach) * 0.85
  const rays = dots.map(({ nx, ny, radius, x, y }) => {
    // Vary the launch depth and how far neighboring dots shed from a stroke.
    const inset = radius * (rim ? 1.05 + jitter() * 0.8 : 0.7)
    const extent = radius * (rim ? 1.85 + jitter() * 1.05 : 1)
    const size = radius * (rim ? 1.08 + jitter() * 0.42 : 1)
    return {
      x: rim ? x : x - nx * inset,
      y: rim ? y : y - ny * inset,
      dx: nx * (inset + extent),
      dy: ny * (inset + extent),
      radius: size,
      delay: -y + jitter() * 30,
    }
  })
  return stagger(rays).map((track, i) => {
    // Letter strokes are narrower than the shield. Scale the same scatter
    // relative to the shorter path so dots keep moving off the letter edge.
    spreadTrack(
      track,
      i < rays.length ? -1 : 1,
      track.radius * (rim ? 0.62 : 0.45),
      scatter,
      jitter,
    )
    track.dx *= travel
    track.dy *= travel
    if (rim) {
      // Pass through the resting rim instead of gathering inside the stroke.
      track.x -= track.dx / 2
      track.y -= track.dy / 2
    }
    return track
  })
}

function rimLaunchDepth(radius: number) {
  return shieldRimInset(radius) - radius + radius * 0.85
}

interface RimRay extends Omit<Track, 'fade'> {
  originX: number
  originY: number
  maxInset: number
}

interface RimAnchor extends Particle {
  dx: number
  dy: number
}

function makeRimRay(
  dot: Particle,
  direction: { dx: number; dy: number; start: number; maxInset?: number },
  radius: number,
  spacing: number,
  jitter: () => number,
): RimRay {
  const { dx, dy, maxInset = Infinity } = direction
  const distance = Math.max(dot.radius, Math.hypot(dx, dy))
  const { grain, notch } = rimTexture(dx, dy, spacing)
  const recess = Math.min(spacing * 0.4 * notch, maxInset) / distance
  const start = direction.start - recess
  const end = 1 + ((0.3 + 0.18 * grain) * radius) / distance - (2 * recess) / 3
  const scale = 0.94 + 0.27 * grain - 0.21 * notch
  return {
    x: dot.x + dx * (start - 1),
    y: dot.y + dy * (start - 1),
    originX: dot.x - dx,
    originY: dot.y - dy,
    maxInset: maxInset - recess * distance,
    dx: dx * (end - start),
    dy: dy * (end - start),
    radius: dot.radius * Math.max(0.55, Math.min(1.15, scale)),
    delay: -dy + jitter() * 30,
  }
}

function buildRimTracks(
  rays: RimRay[],
  radius: number,
  spacing: number,
  settings: ParticleSettings,
  jitter: () => number,
) {
  const { reach, scatter } = particleMotion(settings)
  const tracks = stagger(rays)
  const rimDepth = Math.max(0, 2 * settings.gravity - 1) * spacing
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i]!
    spreadTrack(track, i < rays.length ? -1 : 1, radius, scatter, jitter)
    if (rimDepth > 0) {
      // Stagger the launch depth to keep the next dots behind the fading ones.
      const phase = ((i % rays.length) * 0.61803398875) % 1
      const depth = Math.min(
        rimDepth * (i < rays.length ? phase : 1 - phase),
        track.maxInset,
      )
      const x = track.x - track.originX
      const y = track.y - track.originY
      const inset = depth / Math.hypot(x, y)
      track.x -= x * inset
      track.y -= y * inset
    }
    const travel = 0.85 * reach
    track.dx *= travel
    track.dy *= travel
  }
  return tracks
}

function buildRimCoreTracks(
  anchors: RimAnchor[],
  spacing: number,
  settings: ParticleSettings,
  jitter: () => number,
) {
  const { reach, scatter } = particleMotion(settings)
  return stagger(anchors.map(anchor => ({ ...anchor, delay: jitter() }))).map(
    dot => {
      const travel = Math.min(1, (1.4 * spacing) / Math.hypot(dot.dx, dot.dy))
      const tilt = (jitter() * scatter) / 3
      const dx = (dot.dx - dot.dy * tilt) * travel
      const dy = (dot.dy + dot.dx * tilt) * travel
      return {
        ...dot,
        x: dot.x - dx / 2,
        y: dot.y - dy / 2,
        dx: dx * reach,
        dy: dy * reach,
        radius: dot.radius * 0.78,
      }
    },
  )
}

function wordStrokeInset(
  field: Field,
  dot: Particle & { nx: number; ny: number },
  preferredDepth: number,
) {
  // Follow the local normal until the stroke ends. Narrow strokes substitute
  // their deepest point for the shield's wider launch area.
  const span = Math.ceil(preferredDepth * 2 * density)
  let bestDepth = 0
  let start = 0
  let end = 0
  for (let i = 0; i <= span; i++) {
    const distance = i / density
    const col = Math.floor((dot.x - dot.nx * distance - field.x) * density)
    const row = Math.floor((dot.y - dot.ny * distance - field.y) * density)
    if (col < 0 || col >= field.width) {
      break
    }
    const depth = (field.data[row * field.width + col] ?? 0) / (8 * density)
    if (depth === 0) {
      break
    }
    if (bestDepth < preferredDepth && depth > bestDepth) {
      bestDepth = depth
      start = distance
    }
    end = distance
  }
  return { start, end }
}

export function prepareWordRimParticleTracks(
  field: Field,
  dots: ReturnType<typeof wordRimDots>,
  size: number,
) {
  const radius = dotRadius('word', size, 'official')
  const spacing = shieldRimPitch(radius)
  const preferredDepth = rimLaunchDepth(radius)
  const launchJitter = particleJitter()
  const anchors: RimAnchor[] = []
  const rays = dots.map(dot => {
    const { end, start } = wordStrokeInset(field, dot, preferredDepth)
    if (start >= radius) {
      // Keep the inner row rooted in the stroke, even around narrow counters.
      anchors.push({
        x: dot.x - dot.nx * start,
        y: dot.y - dot.ny * start,
        radius: dot.radius,
        dx: dot.nx * start,
        dy: dot.ny * start,
      })
    }
    // Map the shield's wider rim to the available stroke and a small fringe.
    // A shorter inset keeps the launch band visible when gravity is high.
    const launch = start * 0.32
    const fringe = spacing * 0.87
    return makeRimRay(
      {
        ...dot,
        x: dot.x + dot.nx * fringe,
        y: dot.y + dot.ny * fringe,
      },
      {
        dx: dot.nx * preferredDepth,
        dy: dot.ny * preferredDepth,
        start: 1 - (launch + fringe) / preferredDepth,
        maxInset: Math.min(
          (start - launch) * 0.45,
          Math.max(0, end - launch - dot.radius),
        ),
      },
      radius,
      spacing,
      launchJitter,
    )
  })
  return (settings: ParticleSettings) => {
    const jitter = particleJitter()
    for (let i = 0; i < rays.length; i++) {
      jitter()
    }
    return {
      tracks: buildRimTracks(rays, radius, spacing, settings, jitter),
      core: buildRimCoreTracks(anchors, spacing, settings, jitter),
    }
  }
}

export function prepareDottedWordParticleTracks(
  field: Field,
  word: Design['word'],
  ink: Particle[],
) {
  const edge = wordRimDots(field, word.size, word.taper)
  const key = ({ x, y }: Particle) => `${x},${y}`
  const rimPoints = new Set(edge.map(key))
  const core = dottedWordParticleDots(
    field,
    ink.filter(dot => !rimPoints.has(key(dot))),
  )
  return (settings: ParticleSettings) =>
    wordParticleTracks(edge, settings).concat(
      wordParticleTracks(core, settings, 'core'),
    )
}

export function prepareShieldParticleTracks(
  fields: { shield: Field; bolt: Field },
  design: Design,
  dotted: boolean,
  dottedInk?: Particle[],
) {
  const { layout, shield } = design
  const launchJitter = particleJitter()
  const { brush, edgeTaper = 0, gapFill, size, taper } = shield
  const field = fields.shield
  const radius = dotRadius('shield', size, layout)
  const inset = shieldRimInset(radius) - radius
  const spacing = shieldRimPitch(radius)
  const cx = field.x + field.width / (2 * density)
  const cy = field.y + field.height / (2 * density)
  const edgeDots = fitShieldDots(field, spacing / 2, true).map(
    ({ depth, x, y }) => ({
      x,
      y,
      radius: taperedRadius(radius, edgeTaper, depth, spacing),
    }),
  )
  const interiorInk: Particle[] = dottedInk ?? []
  if (dotted && dottedInk === undefined) {
    const grid = fitDots(field, 'shield', size, layout, fields.bolt)
    renderDots('shield', grid, taper, gapFill, brush, interiorInk, edgeTaper)
  }

  const rays = edgeDots.map(dot => {
    const dx = dot.x - cx
    const dy = dot.y - cy
    const start = rimStart(field, dx, dy, rimLaunchDepth(radius))
    return makeRimRay(dot, { dx, dy, start }, radius, spacing, launchJitter)
  })
  const interiorJitter = particleJitter()
  const interior = interiorInk
    .filter(({ x, y }) => {
      const col = Math.floor((x - field.x) * density)
      const row = Math.floor((y - field.y) * density)
      // The rim supplies the motion in the outer band in either style.
      return (
        (field.data[row * field.width + col] ?? 0) >=
        (inset + radius / 4) * 8 * density
      )
    })
    .map(dot => {
      const dx = dot.x - cx
      const dy = dot.y - cy
      const distance = Math.max(dot.radius, Math.hypot(dx, dy))
      const unit = dot.radius / distance
      const nearBolt = touchesBolt(dot, dot.radius * 1.6, fields.bolt)
      const start = 1 - (nearBolt ? 0 : 0.7 * unit)
      const end = 1 + (nearBolt ? 0.15 * unit : unit)
      return {
        x: cx + dx * start,
        y: cy + dy * start,
        dx: dx * (end - start),
        dy: dy * (end - start),
        radius: dot.radius,
        delay: -dy + interiorJitter() * 30,
      }
    })
  // The SVG fills the center. Start the inner dots one row behind its
  // edge so they can emerge from the shield without opening holes.
  const coreInset = 3.25 * spacing
  const grid = dotted
    ? []
    : shieldGrid(field, radius, (depth, x, y) => {
        if (depth >= coreInset + spacing) {
          return 0
        }
        const rows = (depth - inset - radius / 4) / spacing
        const { grain, notch } = rimTexture(x - cx, y - cy, spacing)
        const remaining = rows - notch
        if (remaining < 0) {
          return 0
        }
        return spacing * Math.min(0.74, 0.37 + 0.17 * remaining + 0.12 * grain)
      })

  // Mirror the staggered grid, but let each dot leave at its own time.
  const anchors = grid.map(dot => {
    const col = Math.abs(dot.x - cx) / spacing
    const row = (dot.y - cy) / spacing
    const dx = Math.sin(2.4 * row + 0.55 * Math.cos(1.9 * col))
    const dy = Math.sin(2.2 * col + 0.65 * dx)
    const shift = spacing * 0.32
    // Give unpaired dots a smaller offset to break up the line at the tip.
    const side = Math.sign(dot.x - cx) || 0.65
    const x = dot.x + side * shift * dx
    const y = dot.y + shift * dy
    return { ...dot, x, y, dx: x - cx, dy: y - cy }
  })

  return (settings: ParticleSettings) => {
    const { reach, scatter } = particleMotion(settings)
    const jitter = particleJitter()
    // Continue the same seeded sequence after the rim launch offsets.
    for (let i = 0; i < rays.length; i++) {
      jitter()
    }
    const tracks = buildRimTracks(rays, radius, spacing, settings, jitter)

    if (dotted) {
      const core = stagger(interior)
      for (const track of core) {
        tiltDottedTrack(track, (jitter() * scatter) / 4, reach)
      }
      return { core, coreInset: 0, tracks }
    }

    const core = buildRimCoreTracks(anchors, spacing, settings, jitter)
    return { core, coreInset, tracks }
  }
}

export function particleTracks(
  fields: { shield: Field; bolt: Field },
  design: Design,
  dotted: boolean,
) {
  return prepareShieldParticleTracks(
    fields,
    design,
    dotted,
  )(design.particles.shield)
}

export function fitParticleRadius(
  field: Field,
  x: number,
  y: number,
  radius: number,
  bleed = 0,
) {
  // Leave enough clearance for a complete circle at the stroke edge.
  const col = Math.floor((x - field.x) * density)
  const row = Math.floor((y - field.y) * density)
  const depth =
    col < 0 || col >= field.width
      ? 0
      : (field.data[row * field.width + col] ?? 0) / (8 * density)
  const fringe = bleed * Math.min(1, (depth * density) / 2)
  return Math.min(radius, Math.max(0, depth + fringe - 2 / density))
}

export function fitRestingParticle(
  field: Field,
  dot: Particle,
  bleed = 0,
): Particle {
  const { radius, x, y } = dot
  const fittedRadius = fitParticleRadius(field, x, y, radius, bleed)
  if (fittedRadius === radius) {
    return dot
  }

  // Keep the full circle at the closest safe point within one radius of its
  // resting position. A narrow tip may only have room for a smaller circle.
  const col = Math.floor((x - field.x) * density)
  const row = Math.floor((y - field.y) * density)
  const range = Math.ceil(radius * density)
  let best = { x, y, radius: fittedRadius }
  let bestDistance = radius * radius
  for (let dy = -range; dy <= range; dy++) {
    const cy = field.y + (row + dy + 0.5) / density
    for (let dx = -range; dx <= range; dx++) {
      const cx = field.x + (col + dx + 0.5) / density
      const distance = (cx - x) ** 2 + (cy - y) ** 2
      if (distance > bestDistance) {
        continue
      }
      const candidate = fitParticleRadius(field, cx, cy, radius, bleed)
      if (candidate === radius) {
        bestDistance = distance
        best = { x: cx, y: cy, radius }
      } else if (candidate > best.radius) {
        best = { x: cx, y: cy, radius: candidate }
      }
    }
  }
  return best
}

export function sampleParticle(
  track: Track,
  phase: number,
  sample = { x: 0, y: 0, radius: 0, opacity: 0 },
  boundary?: Field,
) {
  // Reset only at zero opacity. Size and distance increase throughout the pass.
  const age = particleAge(phase - track.delay)
  sample.x = track.x + track.dx * age
  sample.y = track.y + track.dy * age
  sample.radius = particleRadiusAt(track.radius, age)
  sample.opacity = particleOpacity(age, track.fade)
  if (boundary) {
    sample.radius = fitParticleRadius(
      boundary,
      sample.x,
      sample.y,
      sample.radius,
    )
  }
  return sample
}

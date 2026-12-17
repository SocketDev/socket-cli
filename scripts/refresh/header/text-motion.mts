import { density, layouts } from './design.mts'
import { animationTiming } from './timing.mts'
import {
  gleamPause,
  gleamRadius,
  headerColumns,
} from '../../../src/utils/terminal/header/art.mts'

import type { Design, Field } from './design.mts'
import type { sampleParticle } from './particles.mts'

type Particle = Parameters<typeof sampleParticle>[0]
type ParticleLayers = Record<'shield' | 'word', readonly Particle[]>

export function textMotionData(
  design: Design,
  fields: Record<'shield' | 'bolt' | 'word', Field>,
  tracks: ParticleLayers,
) {
  const motion = animationTiming(design, fields)
  const rates = design.gleam ?? { shield: 1, word: 1 }
  const timing = {
    particleMs: motion.periods.shield,
    wordParticleMs: motion.periods.word,
    shieldSweepMs: motion.sweep.handoff,
    sweepMs: motion.sweepMs,
    cycleMs: motion.sweepMs + gleamPause,
    shieldGleam: Boolean(rates.shield),
    wordGleam: Boolean(rates.word),
  }

  const particles = mapShieldParticles(fields.shield, tracks.shield)
  const wordParticles = mapWordParticles(fields.word, tracks.word)

  const sweep = {
    first: -gleamRadius / (headerColumns - 1),
    handoff: motion.splitColumn / (headerColumns - 1),
    last: 1 + gleamRadius / (headerColumns - 1),
  }
  const bounds = ({ height, width, x, y }: Field) => ({
    x,
    y,
    width: width / density,
    height: height / density,
  })
  const scale = layouts[design.layout].scale
  const boltSource = {
    shield: bounds(fields.shield),
    aperture: bounds(fields.bolt),
    start: fields.shield.x / scale,
    span:
      (fields.word.x + fields.word.width / density - fields.shield.x) / scale,
  }
  return { timing, particles, wordParticles, sweep, boltSource }
}

function normalizedPoint(field: Field, x: number, y: number): [number, number] {
  return [
    (2 * density * (x - field.x)) / field.width - 1,
    (2 * density * (y - field.y)) / field.height - 1,
  ]
}

function mapTrack(
  field: Field,
  { delay, dx, dy, fade, radius, x, y }: Particle,
) {
  const [startX, startY] = normalizedPoint(field, x, y)
  const [endX, endY] = normalizedPoint(field, x + dx, y + dy)
  return {
    from: { x: startX, y: startY },
    to: { x: endX, y: endY },
    delay,
    fade,
    // The v1.x grid has room for one or two glints at once.
    visibleFraction: 0.45,
    radius: (4 * density * radius) / Math.min(field.width, field.height),
  }
}

const pointDistance = ([x, y]: number[], [u, v]: number[]) =>
  Math.hypot(x! - u!, y! - v!)

export function mapShieldParticles(shield: Field, tracks: readonly Particle[]) {
  // The SVG has room for hundreds of dots. Keep four of its real tracks
  // near the launch times and areas that read clearly on the text grid.
  const candidates = tracks.flatMap(track => {
    const from = normalizedPoint(shield, track.x, track.y)
    const to = normalizedPoint(shield, track.x + track.dx, track.y + track.dy)
    if (
      Math.hypot(...to) <= Math.hypot(...from) ||
      Math.abs(to[0]!) > 1.05 ||
      Math.abs(to[1]!) > 1.05
    ) {
      return []
    }
    return [{ track, from, to, score: 0 }]
  })

  const targets = [
    { from: [0.43, -0.31], to: [0.91, -0.41], delay: 0.03 },
    { from: [-0.54, 0.19], to: [-0.91, 0.13], delay: 0.23 },
    { from: [0.35, 0.38], to: [0.69, 0.44], delay: 0.53 },
    { from: [-0.33, -0.46], to: [-0.71, -0.63], delay: 0.73 },
  ]
  const selected = targets.slice(0, candidates.length).map(target => {
    for (const candidate of candidates) {
      const gap = Math.abs(candidate.track.delay - target.delay)
      candidate.score =
        pointDistance(candidate.from, target.from) +
        pointDistance(candidate.to, target.to) +
        4 * Math.min(gap, 1 - gap)
    }
    candidates.sort((a, b) => a.score - b.score)
    return candidates.shift()!.track
  })

  return selected.map(track => mapTrack(shield, track))
}

export function mapWordParticles(word: Field, tracks: readonly Particle[]) {
  // Keep one visible path near each quarter of the wordmark.
  const selected = new Map<number, Particle>()
  for (const track of tracks) {
    const [x, y] = normalizedPoint(word, track.x, track.y)
    if (Math.abs(x) > 1 || Math.abs(y) > 1) {
      continue
    }
    const band = Math.min(3, Math.floor((x + 1) * 2))
    const previous = selected.get(band)
    if (!previous || track.radius > previous.radius) {
      selected.set(band, track)
    }
  }
  return [...selected.values()].map(track => mapTrack(word, track))
}

import { mapBoltLight, projectBoltLight } from './bolt-projection.mts'

import type { BoltBounds } from './bolt-projection.mts'

// Map the SVG motion onto fixed text ink. Each effect only changes color.
interface TextMotion {
  timing: {
    particleMs: number
    wordParticleMs: number
    shieldSweepMs: number
    sweepMs: number
    cycleMs: number
    shieldGleam: boolean
    wordGleam: boolean
  }
  boltSource: {
    aperture: BoltBounds
    shield: BoltBounds
    start: number
    span: number
  }
  particles: readonly TextParticleTrack[]
  wordParticles: readonly TextParticleTrack[]
  sweep: { first: number; handoff: number; last: number }
}

export interface TextLightStop {
  offset: number
  r: number
  g: number
  b: number
  opacity: number
}

export interface TextMotionLighting {
  word: readonly TextLightStop[]
  shield: readonly TextLightStop[]
  bolt: readonly TextLightStop[]
  spill: readonly TextLightStop[]
  particles: readonly TextLightStop[]
  originalParticles: readonly TextLightStop[]
  wordParticles: readonly TextLightStop[]
}

export interface TextParticleTrack {
  delay: number
  fade: number
  radius: number
  from: { x: number; y: number }
  to: { x: number; y: number }
}

export interface TextMotionLayers {
  shieldGleam: boolean
  shieldParticles: boolean
  wordGleam: boolean
  wordParticles?: boolean
}

export interface TextParticleLayer {
  phase: number | undefined
  tracks: readonly TextParticleTrack[]
}

interface Point {
  u: number
  v: number
  driftX: number
  driftY: number
  kind: 'shield' | 'bolt' | 'word'
  color: readonly number[]
}

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const pulse = (value: number) => Math.exp(-value * value)
const mix = (
  base: readonly number[],
  target: readonly number[],
  amount: number,
) => base.map((value, i) => value + (target[i]! - value) * clamp(amount))

function sampleLight(stops: readonly TextLightStop[], position: number) {
  const t = clamp(position)
  let left = stops[0]!
  for (const right of stops) {
    if (t <= right.offset) {
      if (left === right || right.offset === left.offset) {
        return [left.r, left.g, left.b, left.opacity]
      }
      const blend = (t - left.offset) / (right.offset - left.offset)
      return [
        left.r + (right.r - left.r) * blend,
        left.g + (right.g - left.g) * blend,
        left.b + (right.b - left.b) * blend,
        left.opacity + (right.opacity - left.opacity) * blend,
      ]
    }
    left = right
  }
  return [left.r, left.g, left.b, left.opacity]
}

function applyLight(
  ink: readonly number[],
  stops: readonly TextLightStop[],
  position: number,
  strength: number,
) {
  const light = sampleLight(stops, position)
  return mix(ink, light, light[3]! * strength)
}

export function textMotionFrame(
  elapsed: number,
  handoff: number,
  { boltSource, particles, sweep, timing, wordParticles }: TextMotion,
) {
  const time = timing.cycleMs ? elapsed % timing.cycleMs : 0
  const activity = clamp(Math.min(time, timing.sweepMs - time) / 120)
  const position =
    time < timing.shieldSweepMs
      ? sweep.first +
        ((sweep.handoff - sweep.first) * time) / timing.shieldSweepMs
      : sweep.handoff +
        ((sweep.last - sweep.handoff) * (time - timing.shieldSweepMs)) /
          (timing.sweepMs - timing.shieldSweepMs || 1)
  const phase = (period: number) =>
    period && elapsed ? (elapsed % period) / period : undefined
  return projectTextMotion(
    position,
    activity,
    sweep.handoff,
    handoff,
    { phase: phase(timing.particleMs), tracks: particles },
    { phase: phase(timing.wordParticleMs), tracks: wordParticles },
    mapBoltLight(
      boltSource.shield,
      projectBoltLight(
        boltSource.aperture,
        boltSource.start + position * boltSource.span,
      ),
    ),
  )
}

export function projectTextMotion(
  position: number,
  activity: number,
  split: number,
  handoff: number,
  shield: TextParticleLayer,
  word: TextParticleLayer,
  bolt?: ReturnType<typeof mapBoltLight>,
) {
  const center =
    position < split
      ? (position * handoff) / split
      : handoff + ((position - split) * (1 - handoff)) / (1 - split)
  return {
    activity,
    center,
    lights: particleLights(shield),
    wordLights: particleLights(word),
    bolt,
  }
}

function particleLights({ phase, tracks }: TextParticleLayer) {
  if (phase === undefined) {
    return []
  }
  return tracks.flatMap(({ delay, fade, from, radius, to }) => {
    // Keep selected paths visible briefly so two can overlap on the grid.
    const age = ((phase + 1 - delay) % 1) / 0.45
    if (age >= 1) {
      return []
    }
    const envelope = Math.min(1, Math.min(age, 1 - age) / fade)
    return [
      {
        x: from.x + (to.x - from.x) * age,
        y: from.y + (to.y - from.y) * age,
        light: envelope ** 2 * (3 - 2 * envelope),
        radius: radius * (1 + 0.1 * age),
      },
    ]
  })
}

function particleWeight(
  point: Point,
  lights: ReturnType<typeof particleLights>,
  radius: number,
) {
  let weight = 0
  for (const light of lights) {
    const distance = Math.hypot(point.driftX - light.x, point.driftY - light.y)
    weight = Math.max(
      weight,
      pulse(distance / Math.max(radius, light.radius)) * light.light,
    )
  }
  return weight
}

export function textMotionColor(
  point: Point,
  frame: ReturnType<typeof textMotionFrame>,
  layers: TextMotionLayers,
  wordSlant: number,
  lighting: TextMotionLighting,
  intensity = 0.94,
  particleRadius = 0.18,
) {
  const { activity, bolt, center, lights, wordLights } = frame
  const distance = point.u - center
  const ink = point.color
  if (point.kind === 'word') {
    const diagonal = distance + wordSlant * point.v
    const color =
      layers.wordGleam && activity
        ? applyLight(
            ink,
            lighting.word,
            0.5 + diagonal / 0.22,
            intensity * activity,
          )
        : ink
    if (!layers.wordParticles || !wordLights.length) {
      return color
    }
    const glint = particleWeight(point, wordLights, particleRadius)
    return applyLight(color, lighting.wordParticles, 0, glint * intensity)
  }

  const gleam = layers.shieldGleam && activity
  if (point.kind === 'bolt') {
    return gleam && bolt
      ? applyLight(
          ink,
          lighting.bolt,
          (point.driftX - bolt.left) / (bolt.right - bolt.left),
          intensity * activity * bolt.opacity,
        )
      : ink
  }

  let color = ink
  if (gleam) {
    if (bolt) {
      const spillDistance = Math.hypot(
        (point.driftX - bolt.x) / bolt.radiusX,
        (point.driftY - bolt.y) / bolt.radiusY,
      )
      // Soften the projected light volume into a wash on the coarse cells.
      color = applyLight(
        color,
        lighting.spill,
        spillDistance,
        0.28 * intensity * activity * bolt.opacity,
      )
    }
    color = applyLight(
      color,
      lighting.shield,
      0.5 + distance / 0.29,
      intensity * activity,
    )
  }
  if (!layers.shieldParticles || !lights.length) {
    return color
  }
  const glint = particleWeight(point, lights, particleRadius)
  const particle = sampleLight(lighting.particles, (point.driftX + 1) / 2)
  // The thin SVG dots need extra contrast when represented by a whole tile.
  const litParticle = mix(particle, sampleLight(lighting.shield, 0.5), 0.72)
  return mix(color, litParticle, glint * particle[3]! * 0.7 * intensity)
}

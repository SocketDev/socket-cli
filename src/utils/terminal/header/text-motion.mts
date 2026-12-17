import { gleamActivity } from './art.mts'
import { mapBoltLight, projectBoltLight } from './bolt-projection.mts'
import {
  particleAge,
  particleOpacity,
  particleRadiusAt,
} from './particle-sample.mts'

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
  visibleFraction: number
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
  tint?: ReturnType<typeof particleTint> | undefined
}

const clamp = (value: number) => Math.max(0, Math.min(1, value))
const mix = (
  base: readonly number[],
  target: readonly number[],
  amount: number,
) => {
  const t = clamp(amount)
  return [
    base[0]! + (target[0]! - base[0]!) * t,
    base[1]! + (target[1]! - base[1]!) * t,
    base[2]! + (target[2]! - base[2]!) * t,
  ]
}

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
  if (
    !strength ||
    (position <= 0 && !stops[0]!.opacity) ||
    (position >= 1 && !stops.at(-1)!.opacity)
  ) {
    return ink
  }
  const light = sampleLight(stops, position)
  return light[3] ? mix(ink, light, light[3] * strength) : ink
}

export function textMotionFrame(
  elapsed: number,
  handoff: number,
  { boltSource, particles, sweep, timing, wordParticles }: TextMotion,
) {
  const time = timing.cycleMs ? elapsed % timing.cycleMs : 0
  const activity = gleamActivity(time, timing.sweepMs)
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

export function sampleTextParticle(
  { delay, fade, from, radius, to, visibleFraction }: TextParticleTrack,
  phase: number,
) {
  const age = Math.min(1, particleAge(phase - delay) / visibleFraction)
  return {
    x: from.x + (to.x - from.x) * age,
    y: from.y + (to.y - from.y) * age,
    light: particleOpacity(age, fade),
    radius: particleRadiusAt(radius, age),
  }
}

function particleLights({ phase, tracks }: TextParticleLayer) {
  return phase === undefined
    ? []
    : tracks
        .map(track => sampleTextParticle(track, phase))
        .filter(light => light.light > 0)
}

function particleWeight(
  point: Point,
  lights: ReturnType<typeof particleLights>,
  radius: number,
) {
  let weight = 0
  for (const light of lights) {
    if (light.light <= weight) {
      continue
    }
    const x = point.driftX - light.x
    const y = point.driftY - light.y
    const r = Math.max(radius, light.radius)
    weight = Math.max(
      weight,
      Math.exp(-(x * x + y * y) / (r * r)) * light.light,
    )
  }
  return weight
}

// The tint follows the shield gradient. Only the glint moves.
export function particleTint(driftX: number, lighting: TextMotionLighting) {
  const particle = sampleLight(lighting.particles, (driftX + 1) / 2)
  return {
    color: mix(particle, sampleLight(lighting.shield, 0.5), 0.72),
    opacity: particle[3]!,
  }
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
  const tint = point.tint ?? particleTint(point.driftX, lighting)
  return mix(color, tint.color, glint * tint.opacity * 0.7 * intensity)
}

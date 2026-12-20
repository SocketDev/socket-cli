import { gleamActivity } from './art.mts'
import { mapBoltLight, projectBoltLight } from './bolt-projection.mts'
import {
  particleAge,
  particleEase,
  particleOpacity,
  particleRadiusAt,
} from './particle-sample.mts'

import type { BoltBounds } from './bolt-projection.mts'

// Map the SVG motion onto the ink in the terminal grid.
export interface TextMotion {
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
  wordParticles: readonly TextLightStop[]
}

export interface TextParticleTrack {
  delay: number
  cells: readonly [first: number, second: number]
  steps?: readonly [startBit: number, endBit: number]
  handoff?: readonly [startAge: number, endAge: number]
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
export const mixTextColor = (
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
  return light[3] ? mixTextColor(ink, light, light[3] * strength) : ink
}

export function textMotionFrame(
  elapsed: number,
  handoff: number,
  { boltSource, particles, sweep, timing, wordParticles }: TextMotion,
  repeatGleam = true,
) {
  const time =
    repeatGleam && timing.cycleMs ? elapsed % timing.cycleMs : elapsed
  const activity = gleamActivity(time, timing.sweepMs)
  const position =
    time < timing.shieldSweepMs
      ? sweep.first +
        ((sweep.handoff - sweep.first) * time) / timing.shieldSweepMs
      : sweep.handoff +
        ((sweep.last - sweep.handoff) * (time - timing.shieldSweepMs)) /
          (timing.sweepMs - timing.shieldSweepMs || 1)
  const phase = (period: number) =>
    period ? (elapsed % period) / period : undefined
  return projectTextMotion(
    position,
    activity,
    sweep.handoff,
    handoff,
    { phase: phase(timing.particleMs), tracks: particles },
    { phase: phase(timing.wordParticleMs), tracks: wordParticles },
    activity && timing.shieldGleam
      ? mapBoltLight(
          boltSource.shield,
          projectBoltLight(
            boltSource.aperture,
            boltSource.start + position * boltSource.span,
          ),
        )
      : undefined,
    elapsed,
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
  elapsed = 120,
) {
  const center =
    position < split
      ? (position * handoff) / split
      : handoff + ((position - split) * (1 - handoff)) / (1 - split)
  // Open on the resting logo. Subsequent loop wraps keep the particle clock.
  const particleGain = particleEase(clamp(elapsed / 120))
  return {
    activity,
    center,
    lights: particleLights(shield, particleGain),
    wordLights: particleLights(word, particleGain),
    bolt,
  }
}

export function sampleTextParticle(
  { delay, fade, from, radius, to }: TextParticleTrack,
  phase: number,
) {
  const age = particleAge(phase - delay)
  return {
    x: from.x + (to.x - from.x) * age,
    y: from.y + (to.y - from.y) * age,
    light: particleOpacity(age, fade),
    radius: particleRadiusAt(radius, age),
  }
}

// Crossfade from the launch cell to the destination cell in source time.
// The two shares preserve the full source opacity envelope.
export function sampleTextParticleCells(
  track: TextParticleTrack,
  phase: number,
) {
  const age = particleAge(phase - track.delay)
  const light = particleOpacity(age, track.fade)
  const radius = particleRadiusAt(track.radius, age)
  if (track.cells[0] === track.cells[1]) {
    return { first: light, second: 0, radius }
  }
  const [start, end] = track.handoff ?? [0, 1]
  const blend = particleEase(clamp((age - start) / (end - start)))
  return { first: light * (1 - blend), second: light * blend, radius }
}

// A dot straddles two diagonal blocks as it crosses the cell center.
// Leave the ends dark so the next dot can pass through the same row.
export const blockParticleInset = 0.1

export function blockParticleReach(radius: number) {
  return Math.min(0.05, particleRadiusAt(radius, 0.5) / 2)
}

interface ParticleLight {
  level: number
  bit: number
}

const noParticleLights: ReadonlyMap<number, ParticleLight> = new Map()

function particleLights({ phase, tracks }: TextParticleLayer, gain: number) {
  if (phase === undefined || !gain || !tracks.length) {
    return noParticleLights
  }
  const lights = new Map<number, ParticleLight>()
  for (const track of tracks) {
    if (track.steps && track.cells[0] === track.cells[1]) {
      const age = particleAge(phase - track.delay)
      const inset = blockParticleInset
      if (age <= inset || age >= 1 - inset) {
        continue
      }
      const reach = blockParticleReach(track.radius)
      const [start, end] = track.steps
      const crossing = Math.abs(age - 0.5) < reach
      const bit = crossing ? start | end : age < 0.5 ? start : end
      const fade = particleOpacity((age - inset) / (1 - 2 * inset), track.fade)
      // Spread the light across both blocks while they share a color.
      const radius = particleRadiusAt(track.radius, age)
      const area = Math.min(1, (radius / 0.09) ** 2)
      const level = Math.round(gain * area * fade * (crossing ? 9 : 16)) / 16
      const cell = track.cells[0]
      if (level > (lights.get(cell)?.level ?? 0)) {
        lights.set(cell, { level, bit })
      }
      continue
    }
    const { first, radius, second } = sampleTextParticleCells(track, phase)
    const strength = gain * Math.min(1, radius / 0.065)
    for (const index of [0, 1] as const) {
      const cell = track.cells[index]
      const light = index ? second : first
      const level = Math.round(light * strength * 16) / 16
      if (level > (lights.get(cell)?.level ?? 0)) {
        lights.set(cell, { level, bit: track.steps?.[index] ?? 0 })
      }
    }
  }
  return lights
}

// Keep the particle hue close to the shield's local gradient.
export function particleTint(
  driftX: number,
  kind: 'shield' | 'word',
  lighting: TextMotionLighting,
) {
  if (kind === 'word') {
    const light = sampleLight(lighting.wordParticles, 0)
    return { color: light, opacity: light[3]! * 0.54 }
  }
  const light = sampleLight(lighting.particles, (driftX + 1) / 2)
  return {
    color: mixTextColor(light, sampleLight(lighting.shield, 0.5), 0.65),
    opacity: light[3]! * 0.31,
  }
}

export function textMotionColor(
  point: Point,
  frame: ReturnType<typeof textMotionFrame>,
  wordSlant: number,
  lighting: TextMotionLighting,
  intensity: number,
  ink = point.color,
) {
  const { bolt, center } = frame
  const distance = point.u - center
  if (point.kind === 'word') {
    const diagonal = distance + wordSlant * point.v
    return applyLight(ink, lighting.word, 0.5 + diagonal / 0.22, intensity)
  }

  if (point.kind === 'bolt') {
    return bolt
      ? applyLight(
          ink,
          lighting.bolt,
          (point.driftX - bolt.left) / (bolt.right - bolt.left),
          intensity * bolt.opacity,
        )
      : ink
  }

  let color = ink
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
      0.28 * intensity * bolt.opacity,
    )
  }
  return applyLight(color, lighting.shield, 0.5 + distance / 0.29, intensity)
}

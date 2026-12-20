import { density, layouts } from './design.mts'
import { mapShieldParticles, mapWordParticles } from './text-particles.mts'
import { animationTiming } from './timing.mts'
import {
  gleamRadius,
  headerColumns,
} from '../../../src/utils/terminal/header/art.mts'

import type { Design, Field } from './design.mts'
import type { sampleParticle } from './particles.mts'

export { mapShieldParticles, mapWordParticles } from './text-particles.mts'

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
    cycleMs: motion.cycleMs,
    shieldGleam: Boolean(rates.shield),
    wordGleam: Boolean(rates.word),
  }

  const particles = timing.particleMs
    ? mapShieldParticles(fields.shield, tracks.shield, design)
    : []
  const wordParticles = timing.wordParticleMs
    ? mapWordParticles(fields.word, tracks.word, design)
    : []

  const sweep = {
    first: -gleamRadius / (headerColumns - 1),
    handoff: motion.splitColumn / (headerColumns - 1),
    last: 1 + gleamRadius / (headerColumns - 1),
  }
  const boltSource = textBoltSource(design, fields)
  return { timing, particles, wordParticles, sweep, boltSource }
}

export function textBoltSource(
  design: Pick<Design, 'layout'>,
  fields: Record<'shield' | 'bolt' | 'word', Field>,
) {
  const bounds = ({ height, width, x, y }: Field) => ({
    x,
    y,
    width: width / density,
    height: height / density,
  })
  const scale = layouts[design.layout].scale
  return {
    shield: bounds(fields.shield),
    aperture: bounds(fields.bolt),
    start: fields.shield.x / scale,
    span:
      (fields.word.x + fields.word.width / density - fields.shield.x) / scale,
  }
}

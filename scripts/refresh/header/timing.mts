import { density, layouts, particleSpeedRange, wordOffset } from './design.mts'
import {
  gleamCycle,
  gleamDuration,
  gleamInterval,
  gleamPosition,
  headerColumns,
  headerFps,
} from '../../../src/utils/terminal/header/art.mts'

import type { Design, Field } from './design.mts'

interface Sweep {
  handoff: number
  duration: number
}

export function mapGleamPhase(phase: number, from: Sweep, to: Sweep) {
  if (phase < from.handoff) {
    return (phase * to.handoff) / from.handoff
  }
  if (phase < from.duration) {
    return (
      to.handoff +
      ((phase - from.handoff) * (to.duration - to.handoff)) /
        (from.duration - from.handoff)
    )
  }
  return to.duration + (phase - from.duration)
}

type Playback = { sweep: Sweep; cycleMs: number }

export function retimeGleamPhase(phase: number, from: Playback, to: Playback) {
  if (phase < from.sweep.duration) {
    return mapGleamPhase(phase, from.sweep, to.sweep)
  }
  const rest =
    (phase - from.sweep.duration) / (from.cycleMs - from.sweep.duration)
  return to.sweep.duration + rest * (to.cycleMs - to.sweep.duration)
}

export function gleamSweep(
  design: Pick<Design, 'layout' | 'gleam'>,
  fields: Record<'word' | 'shield', Field>,
) {
  const { shield, word } = fields
  const scale = layouts[design.layout].scale
  const left = shield.x * scale
  const right = (shield.x + shield.width / density) * scale
  const letters = word.x + wordOffset(design.layout)
  const span = letters + word.width / density - left
  const splitColumn =
    (((right + letters) / 2 - left) / span) * (headerColumns - 1)
  const first = gleamPosition(0)
  const handoff =
    (((splitColumn - first) / (gleamPosition(gleamDuration / 2) - first)) *
      gleamDuration) /
    2
  const rates = design.gleam ?? { shield: 1, word: 1 }
  const shieldMs = handoff / (rates.shield ?? 1)
  const lettersMs = (gleamDuration - handoff) / (rates.word ?? 1)
  return {
    base: { handoff, duration: gleamDuration },
    sweep: { handoff: shieldMs, duration: shieldMs + lettersMs },
    splitColumn,
  }
}

export function animationTiming(
  design: Design,
  fields: Record<'word' | 'shield', Field>,
  fps = headerFps,
) {
  const timing = gleamSweep(design, fields)
  const rates = design.gleam ?? { shield: 1, word: 1 }
  const sweepMs = rates.shield || rates.word ? timing.sweep.duration : 0
  function period(part: 'shield' | 'word') {
    const settings = design.particles[part]
    return settings.animate && design[`${part}Style`] !== 'solid'
      ? gleamInterval / (settings.speed ?? particleSpeedRange.default)
      : 0
  }
  const shield = period('shield')
  const word = period('word')
  // Store the two tracks side by side. The longer one determines storage,
  // but each track wraps independently at its own exact period.
  const periods = { shield, word }
  const loopMs = Math.max(shield, word)
  const frames = (ms: number) =>
    ms ? Math.max(1, Math.round((ms * fps) / 1000)) : 0
  return {
    ...timing,
    sweepMs,
    periods,
    ...gleamCycle(sweepMs, periods),
    loopMs,
    sweepFrames: frames(sweepMs),
    loopFrames: frames(loopMs),
  }
}

// Drafts may use independent clocks. The shipped logo must light the
// same dots on every pass so the terminal can reuse the first sweep.
const replayMs = 5000
export function replayIssue(
  { cycleMs, periods, replayLights }: ReturnType<typeof animationTiming>,
  gleam: Design['gleam'] = { shield: 1, word: 1 },
) {
  if (!(periods.shield && gleam.shield) && !(periods.word && gleam.word)) {
    return 'Turn on particles and gleam on the same part of the logo.'
  }
  if (
    (periods.shield && periods.shield !== replayMs) ||
    (periods.word && periods.word !== replayMs)
  ) {
    return `Set each active particle speed to ${(gleamInterval * 100) / replayMs}% for a five-second loop.`
  }
  if (!replayLights || cycleMs !== replayMs) {
    return 'Adjust the gleam speed so the sweep lasts 1.5 to 2.5 seconds.'
  }
  return undefined
}

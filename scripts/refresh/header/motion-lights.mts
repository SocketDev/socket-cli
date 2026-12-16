import { wordRimParticleColor } from './design.mts'

import type {
  TextLightStop,
  TextMotionLighting,
} from '../../../src/utils/terminal/header/text-motion.mts'

function readStopColor(input: string) {
  const value = input.trim().toLowerCase()
  if (value === 'white' || value === 'black' || value === 'transparent') {
    const level = value === 'white' ? 255 : 0
    return [level, level, level, value === 'transparent' ? 0 : 1] as const
  }
  if (/^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/u.test(value)) {
    const hex = value.slice(1)
    const channels =
      hex.length <= 4 ? [...hex].map(char => char + char) : hex.match(/../gu)!
    const [r, g, b, alpha = 255] = channels.map(channel =>
      Number.parseInt(channel, 16),
    )
    return [r!, g!, b!, alpha / 255] as const
  }
  const rgb = /^rgba?\(([^)]+)\)$/u.exec(value)?.[1]
  if (rgb) {
    const tokens = rgb.trim().split(/[\s,/]+/u)
    if (tokens.length === 3 || tokens.length === 4) {
      const channels = tokens.map((token, i) => {
        const max = i === 3 ? 1 : 255
        const level = token.endsWith('%')
          ? (Number(token.slice(0, -1)) * max) / 100
          : Number(token)
        return Math.max(0, Math.min(max, level))
      })
      const [r, g, b, alpha = 1] = channels
      if (channels.every(Number.isFinite)) {
        return [Math.round(r!), Math.round(g!), Math.round(b!), alpha] as const
      }
    }
  }
  throw new Error(`Unsupported SVG light color: ${input}`)
}

export function motionLightStop(
  offset: number,
  color: string,
  opacity: number,
): TextLightStop {
  const [r, g, b, alpha] = readStopColor(color)
  return { offset, r, g, b, opacity: opacity * alpha }
}

export function motionLighting(
  gradient: (id: string) => readonly TextLightStop[],
): TextMotionLighting {
  return {
    word: gradient('word-gleam'),
    shield: gradient('original-shield-gleam'),
    bolt: gradient('bolt-window-color'),
    spill: gradient('bolt-light-color'),
    particles: gradient('particle-shield-color'),
    originalParticles: gradient('original-particle-color'),
    wordParticles: [motionLightStop(0, wordRimParticleColor, 1)],
  }
}

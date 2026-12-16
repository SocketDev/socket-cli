/* global document matchMedia requestAnimationFrame cancelAnimationFrame */

import {
  textMotionColor,
  textMotionFrame,
} from '../../../../src/utils/terminal/header/text-motion.mts'

const textArt = await fetch('./pixels.json').then(response => response.json())
const { sourceMotion, timing } = textArt
const wordSlant = (sourceMotion.wordShear * textArt.height) / textArt.width

const soft = {
  shieldBand: 0.145,
  shieldGlow: [255, 173, 249],
  boltTint: [225, 174, 252],
  particle: 0.12,
  wordSlant: 0.21,
  wordBand: 0.073,
  wordTint: [174, 102, 235],
}
const styles = {
  soft,
  drift: {
    ...soft,
    particle: 0.7,
    outward: true,
  },
  streak: {
    shieldBand: 0.145,
    shieldGlow: [255, 171, 249],
    boltTint: [222, 169, 253],
    particle: 0.18,
    wordSlant: 0.3,
    wordBand: 0.052,
    wordTint: [149, 80, 226],
  },
}

document.querySelector('#word-particle-toggle').hidden =
  !sourceMotion.wordParticles.length
const duration = timing.cycleMs
function geometry({ height, width }, tiles) {
  const shield = tiles.filter(tile => tile.kind !== 'word')
  const right = Math.max(...shield.map(tile => tile.x + tile.w))
  const top = Math.min(...shield.map(tile => tile.y))
  const bottom = Math.max(...shield.map(tile => tile.y + tile.h))
  const word = tiles.filter(tile => tile.kind === 'word')
  const wordLeft = Math.min(...word.map(tile => tile.x))
  const wordRight = Math.max(...word.map(tile => tile.x + tile.w))
  const wordTop = Math.min(...word.map(tile => tile.y))
  const wordBottom = Math.max(...word.map(tile => tile.y + tile.h))
  return {
    handoff: (right + wordLeft) / (2 * width),
    points: tiles.map((tile, i) => {
      const x = tile.x + tile.w / 2
      const y = tile.y + tile.h / 2
      return {
        ...tile,
        u: x / width,
        v: y / height - 0.5,
        seed: ((i * 31) % 127) / 127,
        driftX:
          tile.kind === 'word'
            ? ((x - wordLeft) * 2) / (wordRight - wordLeft) - 1
            : (x * 2) / right - 1,
        driftY:
          tile.kind === 'word'
            ? ((y - wordTop) * 2) / (wordBottom - wordTop) - 1
            : ((y - top) * 2) / (bottom - top) - 1,
      }
    }),
  }
}

const textGeometry = geometry(textArt, textArt.tiles)

const tau = Math.PI * 2
const play = document.querySelector('#play')
const rest = document.querySelector('#rest')
const speed = document.querySelector('#speed')
const phase = document.querySelector('#phase')
phase.max = Math.floor(duration)
const gain = document.querySelector('#gain')
const time = document.querySelector('#time')
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)')
const canvases = Array.from(document.querySelectorAll('canvas'), canvas => {
  canvas.width = textArt.width
  canvas.height = textArt.height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  return {
    canvas,
    context,
    mapped: canvas.dataset.motion === 'mapped',
    style: styles[canvas.dataset.mode],
  }
})
const layers = Object.fromEntries(
  [...document.querySelectorAll('input[data-layer]')].map(input => [
    input.dataset.layer,
    input,
  ]),
)

let elapsed = motionPreference.matches ? 0 : Number(phase.defaultValue)
let playing = false
let frameId = 0
let previousTime
let rate = Number(speed.value)
let intensity = Number(gain.value) / 100

const clamp = value => Math.max(0, Math.min(1, value))
const pulse = value => Math.exp(-value * value)
const mix = (color, target, amount) => {
  const strength = clamp(amount)
  return color.map((channel, i) => channel + (target[i] - channel) * strength)
}

export function referenceFrame(elapsed, handoff = textGeometry.handoff) {
  const time = elapsed % duration
  const particle = (elapsed % timing.particleMs) / timing.particleMs
  if (time >= timing.sweepMs) {
    return { center: Infinity, particle, activity: 0 }
  }
  const margin = 0.23
  const center =
    time < timing.shieldSweepMs
      ? -margin + (time / timing.shieldSweepMs) * (margin + handoff)
      : handoff +
        ((time - timing.shieldSweepMs) /
          (timing.sweepMs - timing.shieldSweepMs)) *
          (1 + margin - handoff)
  const activity = clamp(Math.min(time, timing.sweepMs - time) / 120)
  return { center, particle, activity }
}

const driftPaths = [
  { from: [0.43, -0.31], to: [0.91, -0.41], delay: 0.03 },
  { from: [-0.54, 0.19], to: [-0.91, 0.13], delay: 0.23 },
  { from: [0.35, 0.38], to: [0.69, 0.44], delay: 0.53 },
  { from: [-0.33, -0.46], to: [-0.71, -0.63], delay: 0.73 },
]

// The second particle in each pair starts early enough to travel together.
const driftSpan = 0.45

export function outwardParticles(phase) {
  const particles = []
  for (const { delay, from, to } of driftPaths) {
    const age = ((phase + 1 - delay) % 1) / driftSpan
    if (age >= 1) {
      continue
    }
    const light = clamp(Math.min(age / 0.065, (1 - age) / 0.105))
    particles.push({
      x: from[0] + (to[0] - from[0]) * age,
      y: from[1] + (to[1] - from[1]) * age,
      light,
    })
  }
  return particles
}

function particleGlint(tile, particles) {
  let light = 0
  for (const particle of particles) {
    const dx = tile.driftX - particle.x
    const dy = tile.driftY - particle.y
    const distance = Math.hypot(dx, dy)
    const weight = pulse(distance / 0.18) * particle.light
    light = Math.max(light, weight)
  }
  return light
}

function wordGleam(tile, distance, activity, style) {
  const diagonal = distance + style.wordSlant * tile.v
  const streak = pulse((diagonal + 0.046) / style.wordBand)
  const edge = pulse(diagonal / (style.wordBand * 0.38))
  const violet = mix(tile.color, style.wordTint, streak * intensity * activity)
  return mix(violet, [255, 250, 255], edge * 0.95 * intensity * activity)
}

function shieldGleam(tile, distance, activity, band, style) {
  if (tile.kind === 'bolt') {
    return mix(tile.color, style.boltTint, band * intensity)
  }
  const wake = pulse((distance + 0.16) / 0.16) * activity
  const shade = mix(tile.color, [111, 40, 195], wake * 0.63 * intensity)
  return mix(shade, style.shieldGlow, band * 0.74 * intensity)
}

function shieldParticles(tile, base, particle, band, style, particles) {
  if (style.outward) {
    const glint = particleGlint(tile, particles)
    return mix(base, [255, 203, 253], glint * style.particle * intensity)
  }
  const energy = Math.max(band, 0.67) * style.particle * intensity
  const cycle = Math.sin(
    tau * (particle - tile.u * 1.6 + tile.v * 0.55 + tile.seed),
  )
  const shadow = Math.max(0, -cycle) ** 3 * energy
  const sparkle = Math.max(0, cycle) ** 3 * energy
  const colored = mix(base, [96, 25, 174], shadow * 0.82)
  return mix(colored, [255, 202, 255], sparkle)
}

function colorFor(tile, frame, style, visible) {
  if (elapsed === 0) {
    return tile.color
  }
  const { activity, center, particle, particles } = frame
  const distance = tile.u - center
  if (tile.kind === 'word') {
    return visible.wordGleam
      ? wordGleam(tile, distance, activity, style)
      : tile.color
  }
  const band = pulse(distance / style.shieldBand) * activity
  const base = visible.shieldGleam
    ? shieldGleam(tile, distance, activity, band, style)
    : tile.color
  if (tile.kind === 'bolt' || !visible.shieldParticles) {
    return base
  }
  return shieldParticles(tile, base, particle, band, style, particles)
}

function paint() {
  const visible = Object.fromEntries(
    Object.entries(layers).map(([name, input]) => [name, input.checked]),
  )
  for (const { canvas, context, mapped, style } of canvases) {
    if (canvas.closest('section').hidden) {
      continue
    }
    const frame = mapped
      ? textMotionFrame(elapsed, textGeometry.handoff, {
          ...sourceMotion,
          timing,
        })
      : referenceFrame(elapsed)
    if (!mapped) {
      frame.particles = outwardParticles(frame.particle)
    }
    context.clearRect(0, 0, canvas.width, canvas.height)
    for (const tile of textGeometry.points) {
      const rgb = mapped
        ? textMotionColor(
            tile,
            frame,
            {
              ...visible,
              shieldGleam: visible.shieldGleam && timing.shieldGleam,
              wordGleam: visible.wordGleam && timing.wordGleam,
            },
            wordSlant,
            sourceMotion.lighting,
            intensity,
          )
        : colorFor(tile, frame, style, visible)
      context.fillStyle = `rgb(${rgb.map(Math.round).join(' ')})`
      context.fillRect(tile.x, tile.y, tile.w, tile.h)
    }
  }
  const playhead = elapsed % duration
  phase.value = playhead
  time.value = `${(playhead / 1000).toFixed(2)} / ${(duration / 1000).toFixed(2)} s`
}

function tick(now) {
  if (previousTime !== undefined) {
    elapsed += (now - previousTime) * rate
  }
  previousTime = now
  paint()
  frameId = requestAnimationFrame(tick)
}

function setPlaying(next) {
  if (playing === next) {
    return
  }
  playing = next
  play.textContent = playing ? 'Pause' : 'Play'
  if (playing) {
    previousTime = undefined
    frameId = requestAnimationFrame(tick)
  } else {
    cancelAnimationFrame(frameId)
  }
}

play.addEventListener('click', () => setPlaying(!playing))
rest.addEventListener('click', () => {
  setPlaying(false)
  elapsed = 0
  paint()
})
phase.addEventListener('input', () => {
  setPlaying(false)
  elapsed = Number(phase.value)
  paint()
})
speed.addEventListener('change', () => {
  rate = Number(speed.value)
})
gain.addEventListener('input', () => {
  intensity = Number(gain.value) / 100
  paint()
})
for (const input of Object.values(layers)) {
  input.addEventListener('change', paint)
}
const views = Array.from(document.querySelectorAll('[data-view]'))
for (const button of views) {
  button.addEventListener('click', () => {
    for (const view of views) {
      const selected = view === button
      view.setAttribute('aria-pressed', String(selected))
      document.getElementById(view.dataset.view).hidden = !selected
    }
    paint()
  })
}
motionPreference.addEventListener('change', event => {
  if (event.matches) {
    setPlaying(false)
  }
})
paint()
setPlaying(!motionPreference.matches)

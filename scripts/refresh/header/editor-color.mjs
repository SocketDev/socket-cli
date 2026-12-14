/* global window */
import { showSliderValue } from './editor-values.mjs'

const clamp = n => Math.max(0, Math.min(1, n))
const radians = Math.PI / 180
const hexByte = n => Math.round(n).toString(16).padStart(2, '0')

export function colorToWheel(hex) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../gu)
    .map(byte => Number.parseInt(byte, 16))
  const max = Math.max(r, g, b)
  const span = max - Math.min(r, g, b)
  const sector = !span
    ? 0
    : max === r
      ? (g - b) / span
      : max === g
        ? 2 + (b - r) / span
        : 4 + (r - g) / span
  return {
    hue: (sector * 60 + 360) % 360,
    saturation: max ? span / max : 0,
    value: max / 255,
  }
}

export function wheelToColor({ hue, saturation, value }) {
  const channel = offset => {
    const k = (offset + hue / 60) % 6
    return hexByte(255 * value * (1 - saturation * clamp(Math.min(k, 4 - k))))
  }
  return '#' + channel(5) + channel(3) + channel(1)
}

export function mountColorWheel(picker, apply) {
  const wheel = picker.querySelector('.color-wheel')
  const output = picker.querySelector('output')
  const brightness = picker.querySelector('.color-brightness')
  const system = picker.querySelector('input[type="color"]')
  const sample = picker.querySelector('[id$="-color-sample"]')
  let state
  function sync(hex) {
    // Preserve hue through gray and black, which have no unique hue.
    if (!state || wheelToColor(state) !== hex) {
      state = colorToWheel(hex)
    }
    const { hue, saturation, value } = state
    wheel.style.setProperty(
      '--x',
      50 + 50 * saturation * Math.sin(hue * radians) + '%',
    )
    wheel.style.setProperty(
      '--y',
      50 - 50 * saturation * Math.cos(hue * radians) + '%',
    )
    wheel.style.setProperty('--shade', 1 - value)
    wheel.setAttribute('aria-valuenow', Math.floor(hue))
    wheel.setAttribute(
      'aria-valuetext',
      Math.floor(hue) +
        '° hue, ' +
        Math.round(saturation * 100) +
        '% saturation',
    )
    brightness.value = Math.round(value * 100)
    showSliderValue(brightness, output)
    system.value = hex
  }
  function move(event) {
    const rect = wheel.getBoundingClientRect()
    const dx = (event.clientX - rect.left) / rect.width - 0.5
    const dy = (event.clientY - rect.top) / rect.height - 0.5
    state.hue = (Math.atan2(dx, -dy) / radians + 360) % 360
    state.saturation = clamp(2 * Math.hypot(dx, dy))
    apply(wheelToColor(state), false)
  }
  wheel.addEventListener('pointerdown', event => {
    if (event.button !== 0) {
      return
    }
    wheel.setPointerCapture(event.pointerId)
    move(event)
  })
  wheel.addEventListener('pointermove', event => {
    if (wheel.hasPointerCapture(event.pointerId)) {
      move(event)
    }
  })
  wheel.addEventListener('lostpointercapture', () => apply(wheelToColor(state)))
  wheel.addEventListener('keydown', event => {
    const step = event.shiftKey ? 10 : 1
    switch (event.key) {
      case 'ArrowLeft':
        state.hue = (state.hue + 360 - step) % 360
        break
      case 'ArrowRight':
        state.hue = (state.hue + step) % 360
        break
      case 'ArrowUp':
        state.saturation = clamp(state.saturation + step / 100)
        break
      case 'ArrowDown':
        state.saturation = clamp(state.saturation - step / 100)
        break
      default:
        return
    }
    event.preventDefault()
    apply(wheelToColor(state))
  })
  brightness.addEventListener('input', () => {
    state.value = brightness.valueAsNumber / 100
    apply(wheelToColor(state), false)
  })
  brightness.addEventListener('change', () => apply(wheelToColor(state)))
  system.addEventListener('input', () => apply(system.value))
  if (typeof window.EyeDropper === 'function') {
    sample.hidden = false
    sample.addEventListener('click', async () => {
      try {
        const { sRGBHex } = await new window.EyeDropper().open()
        apply(sRGBHex)
      } catch (error) {
        if (error.name !== 'AbortError') {
          system.click()
        }
      }
    })
  }
  return sync
}

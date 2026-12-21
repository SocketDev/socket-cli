/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs inside the browser preview. */
/* global OffscreenCanvas, document, matchMedia, Image, requestAnimationFrame, cancelAnimationFrame */
import {
  compactPng,
  frameSchedule,
  gleamCycle,
  headerFps,
  headerLayers,
  particleCrops,
  spriteCrop,
} from '../../../src/utils/terminal/header/art.mts'
import { logoGleamColors } from '../../../src/utils/terminal/header/block-logo.mts'
import {
  createMaskReader,
  lightStrip,
  paintStrip,
} from '../../../src/utils/terminal/header/light.mts'

export function mountPreviewLogo(
  view = document.querySelector('#view'),
  logo = view.querySelector('canvas.logo'),
  terminal = document.querySelector('#console'),
  { repeatGleam = false } = {},
) {
  const layout = JSON.parse(logo.dataset.layout)
  const context = logo.getContext('2d')
  const masks = {}
  async function loadMasks() {
    const data = document.getElementById('header-masks')
    const blocks = JSON.parse(data.textContent)
    data.remove()
    const { frameCount, framesPerBlock } = blocks
    await Promise.all(
      ['shield', 'word'].map(async part => {
        if (!layout.light[part]) {
          return
        }
        const deltas = await Promise.all(
          blocks[part].map(async text => {
            const bytes = Uint8Array.fromBase64
              ? Uint8Array.fromBase64(text)
              : Uint8Array.from(atob(text), c => c.charCodeAt(0))
            const stream = new Blob([bytes])
              .stream()
              .pipeThrough(new DecompressionStream('gzip'))
            return new Uint8Array(await new Response(stream).arrayBuffer())
          }),
        )
        masks[part] = createMaskReader(
          framesPerBlock,
          frameCount,
          block => deltas[block],
        )
      }),
    )
  }
  // Keep the light separate from the moving dots. Once a strip has been
  // painted, the browser can composite it directly on every later sweep.
  const offscreen =
    typeof OffscreenCanvas !== 'undefined' &&
    OffscreenCanvas.prototype.transferToImageBitmap &&
    new OffscreenCanvas(1, layout.height).getContext('2d')
  const pixels = offscreen || document.createElement('canvas').getContext('2d')
  if (pixels) {
    pixels.canvas.height = layout.height
  }
  const strips = { shield: [], word: [] }
  let keepImages = repeatGleam && !!offscreen
  let source

  function lightParticles(position, part, frame) {
    const { height, light, width } = layout
    if (!pixels || !masks[part] || frame < layout.loopFrame) {
      return
    }
    // A display change can pair this particle frame with a new light.
    // Keep at most one bitmap per source frame and part.
    const cache = strips[part]
    const prior = cache[frame]
    if (prior && prior.position === position) {
      context.drawImage(prior.image, prior.left, 0)
      return
    }
    const strip = lightStrip(position, part, width, height, light)
    if (!strip) {
      return
    }
    const mask = masks[part](frame - layout.loopFrame, strip.stride * height)
    if (source?.width !== strip.width) {
      pixels.canvas.width = strip.width
      source = pixels.createImageData(strip.width, height)
    }
    if (!paintStrip(mask, strip, height, logoGleamColors, source.data)) {
      return
    }
    pixels.putImageData(source, 0, 0)
    if (keepImages) {
      let image
      try {
        image = pixels.canvas.transferToImageBitmap()
      } catch {
        // A browser can refuse a bitmap even when the API exists.
        keepImages = false
      }
      if (image) {
        prior?.image.close()
        cache[frame] = { image, position, left: strip.left }
        context.drawImage(image, strip.left, 0)
        return
      }
    }
    context.drawImage(pixels.canvas, strip.left, 0)
  }
  let sheet = new Image()
  let compact = !!layout.compact
  let upgrading = false
  function sheetSource(full) {
    const data = document.getElementById('header-sheet')
    const png = data.textContent
    if (full) {
      data.remove()
    }
    return (
      'data:image/png;base64,' + (full ? png : compactPng(png, layout.compact))
    )
  }

  // Keep painting the current sheet until the larger one is ready. Never
  // restart the gleam or request the same upgrade twice during a resize.
  function upgradeSheet() {
    if (upgrading) {
      return
    }
    upgrading = true
    const full = new Image()
    full.addEventListener(
      'load',
      () => {
        sheet = full
        compact = false
      },
      { once: true },
    )
    full.src = sheetSource(true)
  }
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let animation, nextFrame, pausedAt
  let pauseTime = 0
  let held = false
  function setPaused(paused) {
    const wasHeld = held
    held = paused
    if (paused && pausedAt === undefined) {
      pausedAt = performance.now()
      cancelAnimationFrame(animation)
    } else if (!paused && pausedAt !== undefined) {
      pauseTime += performance.now() - pausedAt
      pausedAt = undefined
      if (nextFrame) {
        animation = requestAnimationFrame(nextFrame)
      } else if (!logo.hidden) {
        animateLogo()
      }
    } else if (!paused && wasHeld && !nextFrame && !logo.hidden) {
      animateLogo()
    }
  }
  let openedAt
  function stopLogo() {
    openedAt = undefined
    clearLogo()
  }
  function clearLogo() {
    cancelAnimationFrame(animation)
    nextFrame = undefined
    pausedAt = undefined
    pauseTime = 0
    for (const cache of Object.values(strips)) {
      for (const strip of cache) {
        strip?.image.close()
      }
      cache.length = 0
    }
    context.clearRect(0, 0, layout.width, layout.height)
    logo.style.removeProperty('background-image')
  }
  function animateLogo() {
    clearLogo()
    if (
      document.readyState === 'loading' ||
      motion.matches ||
      held ||
      view.hidden ||
      logo.hidden ||
      (view.tagName === 'DETAILS' && !view.open) ||
      !layout.frameEnds.length
    ) {
      return
    }
    if (!sheet.naturalWidth) {
      if (!sheet.src) {
        sheet.addEventListener('load', animateLogo, { once: true })
        void loadMasks().catch(() => {
          /* Keep the base animation on older browsers. */
        })
        sheet.src = sheetSource(!compact)
      }
      return
    }
    const { height, loopStartMs, width } = layout

    const duration = layout.frameEnds[layout.loopFrame - 1] ?? 0
    const { cycleMs } = gleamCycle(duration, layout.periods)
    const begin = performance.now()
    openedAt ??= begin
    let previous
    let lastOverlay
    let previousCrop
    let lastTime = begin
    let fps = compact ? 60 : headerFps
    let schedule = frameSchedule(layout, fps)
    const samples = new Float64Array(12)
    let sampleCount = 0
    logo.style.backgroundImage = 'none'
    function paint(now) {
      if (terminal.hasAttribute('data-resizing')) {
        animation = requestAnimationFrame(paint)
        return
      }
      // Sample actual browser callbacks, including refresh changes between screens.
      const delta = now - lastTime
      lastTime = now
      if (delta > 0 && delta < 100) {
        samples[sampleCount++] = delta
      }
      if (sampleCount === samples.length) {
        samples.sort()
        const measured = Math.min(headerFps, Math.round(1000 / samples[6]))
        if (compact && measured > 62) {
          upgradeSheet()
        } else if (!compact && Math.abs(measured - fps) > 2) {
          fps = measured
          schedule = frameSchedule(layout, fps)
        }
        sampleCount = 0
      }
      const elapsed = Math.max(0, now - begin - pauseTime)
      // A resize can restart the renderer, but only reopening a command
      // starts a new sweep. The Designer keeps its looping preview.
      const phase = repeatGleam
        ? elapsed % cycleMs
        : Math.max(0, now - openedAt)
      const tick = headerLayers(
        schedule.frameEnds,
        schedule.loopFrame,
        elapsed,
        phase,
      )
      const frame = schedule.source(tick.base)
      const overlay = schedule.source(tick.overlay)
      if (frame !== previous || overlay !== lastOverlay) {
        const tracks = particleCrops(layout, elapsed + (loopStartMs ?? 0))
        const base = tracks?.shield ?? spriteCrop(layout, frame)
        const { left, top, width: tile } = base
        // Restore only the previous sweep under stationary letters. The
        // first paint and moving letters still need the whole wordmark.
        const word = tracks?.word
        const fullWord = word || previous === undefined || layout.light.word
        if (tile < width && (fullWord || previousCrop)) {
          const start = fullWord ? tile : Math.max(tile, previousCrop.offset)
          const end = fullWord
            ? width
            : previousCrop.offset + previousCrop.width
          if (end > start) {
            context.clearRect(start, 0, end - start, height)
            context.drawImage(
              sheet,
              (word?.left ?? tile) + start - tile,
              word?.top ?? 0,
              end - start,
              height,
              start,
              0,
              end - start,
              height,
            )
          }
        }
        previousCrop = undefined
        context.clearRect(0, 0, tile, height)
        context.drawImage(sheet, left, top, tile, height, 0, 0, tile, height)
        if (overlay >= 0) {
          const position = layout.light.positions[overlay]
          const crop = spriteCrop(layout, overlay)
          previousCrop = crop
          context.drawImage(
            sheet,
            crop.left,
            crop.top,
            crop.width,
            height,
            crop.offset,
            0,
            crop.width,
            height,
          )
          lightParticles(position, 'shield', tracks?.shield.index ?? frame)
          lightParticles(position, 'word', tracks?.word.index ?? frame)
        }
        previous = frame
        lastOverlay = overlay
      }
      if (frame < 0 && overlay < 0 && !(repeatGleam && duration)) {
        return
      }
      animation = requestAnimationFrame(paint)
    }
    nextFrame = paint
    paint(begin)
  }
  // Apply the saved size and initial focus before parsing the inline sheet.
  document.addEventListener('DOMContentLoaded', animateLogo, { once: true })
  motion.addEventListener('change', animateLogo)
  view.addEventListener('toggle', animateLogo)
  return { animateLogo, setPaused, stopLogo }
}

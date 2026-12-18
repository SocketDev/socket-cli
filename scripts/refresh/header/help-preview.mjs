/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs inside the browser preview. */
/* global OffscreenCanvas, mac, window, document, matchMedia, Image, ResizeObserver, requestAnimationFrame, cancelAnimationFrame */
import { mountPreviewLegend } from './preview-legend.mjs'
import { mountPreviewSize } from './preview-size.mjs'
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
import {
  detailColumns,
  detailLeader,
} from '../../../src/utils/terminal/help/detail-layout.mts'
import { helpLegend } from '../../../src/utils/terminal/help/shortcuts.mts'

const terminal = document.querySelector('#console')
const view = document.querySelector('#view'),
  list = document.querySelector('#list'),
  again = document.querySelector('#again'),
  heads = [...list.querySelectorAll(':scope > details > summary')],
  logo = document.querySelector('.logo')
const { feedback, keys } = mountPreviewLegend(helpLegend(mac, true))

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
let keepImages = !!offscreen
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
  const strip = lightStrip(position, part, width, light)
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
let animation
function stopLogo() {
  cancelAnimationFrame(animation)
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
  stopLogo()
  if (
    document.readyState === 'loading' ||
    motion.matches ||
    view.hidden ||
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
    const elapsed = Math.max(0, now - begin)
    const phase = elapsed % cycleMs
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
        const end = fullWord ? width : previousCrop.offset + previousCrop.width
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
    if (frame < 0 && overlay < 0 && !duration) {
      return
    }
    animation = requestAnimationFrame(paint)
  }
  paint(begin)
}
// Apply the saved size and initial focus before parsing the inline sheet.
document.addEventListener('DOMContentLoaded', animateLogo, { once: true })
motion.addEventListener('change', animateLogo)
const positionKey = 'socket-cli.help-preview.position.v1'
const commandPanels = [...list.querySelectorAll('[data-cmd]')]
let focusedSummary
let restoringCommand
let restoring = false
let scrollTop = 0

function readPosition() {
  try {
    const position = JSON.parse(window.localStorage.getItem(positionKey))
    return position?.hash === window.location.hash ? position : undefined
  } catch {
    return undefined
  }
}

function savePosition() {
  if (restoring) {
    return
  }
  if (!view.hidden) {
    scrollTop = list.scrollTop
  }
  const section = list.querySelector(':scope > details[open]')
  if (!section) {
    return
  }
  try {
    window.localStorage.setItem(
      positionKey,
      JSON.stringify({
        hash: window.location.hash,
        section: section.firstElementChild.textContent,
        command: section.querySelector('[data-cmd][open]')?.dataset.cmd,
        focusedCommand: focusedSummary?.parentElement.dataset.cmd,
        keyboard: list.hasAttribute('data-keyboard'),
        scrollTop,
        hidden: view.hidden,
      }),
    )
  } catch {
    // Standalone files can have storage disabled.
  }
}

function openHelp(position) {
  const command = commandPanels.find(
    item =>
      item.dataset.cmd ===
      (position ? position.command : window.location.hash.slice(1)),
  )
  const heading =
    heads.find(head => head.textContent === position?.section) ??
    command?.closest('[name="help-sections"]').firstElementChild ??
    heads[0]
  const section = heading.parentElement
  const expanded =
    command?.closest('[name="help-sections"]') === section ? command : undefined
  const focused = commandPanels.find(
    item =>
      item.dataset.cmd === position?.focusedCommand &&
      item.closest('[name="help-sections"]') === section,
  )

  restoring = true
  view.hidden = false
  section.open = true
  const previous = list.querySelector('[data-cmd][open]')
  if (previous && previous !== expanded) {
    previous.open = false
  }
  if (expanded && !expanded.open) {
    // The toggle handler normally scrolls newly opened commands into view.
    // Keep the saved scroll offset when restoring an expanded command.
    restoringCommand = position ? expanded : undefined
    expanded.open = true
  }
  list.toggleAttribute('data-keyboard', Boolean(position?.keyboard))
  focusedSummary =
    (focused ?? (!position && expanded))?.firstElementChild ?? heading
  focusedSummary.focus({
    preventScroll: true,
    focusVisible: Boolean(position?.keyboard),
  })
  scrollTop = Number.isFinite(position?.scrollTop) ? position.scrollTop : 0
  list.scrollTop = scrollTop
  view.hidden = Boolean(position?.hidden)
  again.hidden = !view.hidden
  if (view.hidden) {
    again.focus()
  }
  restoring = false
  animateLogo()
}

again.addEventListener('click', () => {
  view.hidden = false
  again.hidden = true
  focusedSummary?.focus({ preventScroll: true })
  list.scrollTop = scrollTop
  animateLogo()
  savePosition()
})
window.addEventListener('hashchange', () => {
  openHelp()
  savePosition()
})
window.addEventListener('pagehide', savePosition)
list.addEventListener('scroll', savePosition)
list.addEventListener('focusin', event => {
  if (event.target.matches('summary')) {
    focusedSummary = event.target
    savePosition()
  }
})
list.addEventListener('pointermove', () => {
  if (list.hasAttribute('data-keyboard')) {
    list.removeAttribute('data-keyboard')
    savePosition()
  }
})
// Categories always have one open panel. The nested command can close.
list.addEventListener('click', event => {
  if (event.target.closest('#list > details[open] > summary')) {
    event.preventDefault()
  }
})
list.addEventListener(
  'toggle',
  event => {
    const item = event.target
    if (!item.open && item.getAttribute('name') === 'help-sections') {
      item.querySelector('[data-cmd][open]')?.removeAttribute('open')
    }
    if (item.open && item.hasAttribute('data-cmd')) {
      layoutOpenDetails()
    }
    if (item === restoringCommand) {
      restoringCommand = undefined
    } else if (item.open && item.hasAttribute('data-cmd')) {
      // Keep the heading in view when a longer sibling collapses above it.
      if (item.offsetHeight > list.clientHeight - 8) {
        item.firstElementChild.scrollIntoView({ block: 'start' })
      } else {
        item.scrollIntoView({ block: 'nearest' })
      }
    }
    savePosition()
  },
  true,
)
view.addEventListener('keydown', e => {
  if (e.ctrlKey || e.altKey || e.metaKey || !e.target.matches('summary')) {
    return
  }
  const shortcut = e.key.replace(/^Arrow/u, '').toLowerCase()
  if (shortcut === 'left' || keys.has(shortcut)) {
    feedback.press(shortcut)
  }
  const item = e.target.parentElement
  const command = item.hasAttribute('data-cmd')
  const section = command ? item.closest('[name="help-sections"]') : item
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    list.setAttribute('data-keyboard', '')
    const down = e.key === 'ArrowDown'
    if (command) {
      const next = down ? item.nextElementSibling : item.previousElementSibling
      if (next) {
        next.firstElementChild.focus()
      } else if (!down) {
        section.firstElementChild.focus()
      }
      return
    }
    const index = heads.indexOf(e.target)
    const next = heads[index + (down ? 1 : -1)]
    if (next) {
      next.parentElement.open = true
      next.focus()
    }
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    item.open = true
    if (!command) {
      section.querySelector('.commands summary').focus()
    }
  } else if (command && (e.key === 'ArrowLeft' || e.key === 'Escape')) {
    e.preventDefault()
    if (item.open) {
      item.open = false
    } else {
      section.firstElementChild.focus()
    }
  } else if (e.key === 'PageDown' || e.key === 'PageUp') {
    e.preventDefault()
    list.scrollBy(0, (e.key === 'PageDown' ? 1 : -1) * list.clientHeight)
  } else if (e.key === 'q' || e.key === 'Escape') {
    e.preventDefault()
    feedback.clear()
    scrollTop = list.scrollTop
    view.hidden = true
    stopLogo()
    again.hidden = false
    again.focus()
    savePosition()
  }
})

const measure = mountPreviewSize('help', list)

function layoutOpenDetails() {
  const details = list.querySelector('[data-cmd][open] > dl')
  if (!details?.clientWidth) {
    return
  }
  const style = window.getComputedStyle(details)
  const width =
    details.clientWidth -
    parseFloat(style.paddingLeft) -
    parseFloat(style.paddingRight)
  const available = Math.floor(width / measure.getBoundingClientRect().width)
  const leaders = Array.from(details.querySelectorAll('.detail-leader'))
  const labels = leaders.map(leader => leader.previousSibling.textContent)
  const lengths = Array.from(
    details.querySelectorAll('dd'),
    node => node.textContent.length,
  )
  const columns = detailColumns(labels, available, Math.max(...lengths))
  const columnWidth = columns + 'ch'
  if (details.style.getPropertyValue('--detail-columns') === columnWidth) {
    return
  }
  details.style.setProperty('--detail-columns', columnWidth)
  for (const [index, leader] of leaders.entries()) {
    const dots = detailLeader(labels[index], columns)
    leader.textContent = dots
    leader.closest('div').classList.toggle('detail-stacked', dots.length === 0)
  }
}

new ResizeObserver(layoutOpenDetails).observe(list)
openHelp(readPosition())

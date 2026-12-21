/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs in the browser. */
/* global window document localStorage sessionStorage location history getComputedStyle matchMedia Option ResizeObserver requestAnimationFrame cancelAnimationFrame */

import {
  boltLightGradientTransform,
  boltProjectionTransform,
  projectBoltLight,
} from './bolt-light.mts'
import {
  brushFamily,
  canBrushPart,
  mountBrushControls,
  renderGapGuide,
} from './editor-brush.mjs'
import { mountColorWheel } from './editor-color.mjs'
import {
  density,
  dotRadius,
  dotSizeRange,
  dotSvg,
  fitDots,
  fitRestingParticle,
  fitWordRimParticles,
  gleamChannel,
  gleamInterval,
  gleamPosition,
  gleamWeight,
  headerColumns,
  layoutTransforms,
  layouts,
  logoOutlineGeometry,
  logoOutlinePurple,
  logoOutlineStroke,
  logoOutlineWidth,
  normalizeOutlineColor,
  parseDesign,
  particleSpeedRange,
  parts,
  prepareDottedWordParticleTracks,
  prepareShieldParticleTracks,
  prepareWordRimParticleTracks,
  renderDots,
  renderPlacedDots,
  renderSolidLetters,
  renderVectorShield,
  renderWordRim,
  sampleParticle,
  shieldRimPitch,
  wordOffset,
  wordParticleTracks,
  wordRimCoreStroke,
  wordRimDots,
  wordRimParticleColor,
} from './editor-model.mts'
import {
  cancelWindowMs,
  countdownSeconds,
  createCountdown,
  decodeResetHistory,
  editorDesignKeys,
  readPreviewChoice,
  readEditorState as readStoredState,
  resetEditorDesign,
  writeEditorState as writeStoredState,
} from './editor-state.mts'
import { mountUnicodeBlockFallback } from './editor-text.mts'
import { mountTraffic } from './editor-traffic.mjs'
import {
  guidePixels,
  pixelUnit,
  showPixelValue,
  showSliderValue,
} from './editor-values.mjs'
import { mountPreviewLogo } from './preview-logo.mjs'
import {
  mapShieldParticles,
  mapWordParticles,
  textBoltSource,
} from './text-motion.mts'
import {
  animationTiming,
  gleamSweep,
  mapGleamPhase,
  retimeGleamPhase,
} from './timing.mts'
import {
  canCropSheet,
  gleamActivity,
  gleamRadius,
  headerFps,
  headerImageColumns,
} from '../../../src/utils/terminal/header/art.mts'
import { logoGleamColors } from '../../../src/utils/terminal/header/block-logo.mts'
import { mapBoltLight } from '../../../src/utils/terminal/header/bolt-projection.mts'

export const readEditorState = key => readStoredState(key, () => localStorage)
export const writeEditorState = (key, value) =>
  writeStoredState(key, value, () => localStorage)

export const particlePreview = mode =>
  mode === 'particles' || mode === 'particles-gleam'

export function decodeEditorFields(encoded) {
  const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
  return Object.fromEntries(
    parts.map(part => {
      const field = encoded[part]
      let bytes
      if (Uint8Array.fromBase64) {
        bytes = Uint8Array.fromBase64(field.data)
      } else {
        const raw = atob(field.data)
        bytes = new Uint8Array(raw.length)
        for (let i = 0; i < raw.length; i++) {
          bytes[i] = raw.charCodeAt(i)
        }
      }
      // Fields are stored little-endian. Reuse the decoded backing store.
      const data = new Uint16Array(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength / 2,
      )
      if (!littleEndian) {
        const view = new DataView(bytes.buffer, bytes.byteOffset)
        for (let i = 0; i < data.length; i++) {
          data[i] = view.getUint16(i * 2, true)
        }
      }
      return [part, { ...field, data }]
    }),
  )
}

export function guide(x1, y1, x2, y2) {
  const horizontal = y1 === y2
  return (
    '<path class="guides" d="M' +
    x1 +
    ' ' +
    y1 +
    'L' +
    x2 +
    ' ' +
    y2 +
    [
      [x1, y1],
      [x2, y2],
    ]
      .map(([x, y]) =>
        horizontal
          ? 'M' + x + ' ' + (y - 0.65) + 'v1.3'
          : 'M' + (x - 0.65) + ' ' + y + 'h1.3',
      )
      .join('') +
    '"/>'
  )
}
export function label(x, y, value) {
  // Position the unit without a synchronous text measurement on layout changes.
  const width = (value.length - 1) * 0.62 + 0.28
  return `<g class="measure" transform="translate(${x} ${y})">
    <text x="-.5em" text-anchor="middle" textLength="${width}em" lengthAdjust="spacingAndGlyphs">${value}</text>
    <use href="#pixel-unit" x="${width / 2 - 0.42}em" y="-.72em" width=".96em" height=".7em"/>
  </g>`
}
export function paintDotGleam(dots, position, shear = 0, centerY = 0) {
  for (const { channels, column, dot, pale } of dots) {
    const yOffset = shear ? (dot.cy.baseVal.value - centerY) * shear : 0
    const weight = gleamWeight(column + yOffset, position)
    if (weight) {
      dot.style.fill =
        'rgb(' +
        channels
          .map((v, c) => gleamChannel(v, c, weight, pale, logoGleamColors))
          .join(',') +
        ')'
    } else if (dot.style.fill) {
      dot.style.removeProperty('fill')
    }
  }
}

export function seconds(ms) {
  return ms ? Number((ms / 1000).toFixed(3)) + ' s' : 'Off'
}

export function particleMotionPhase(elapsed, rate, offset) {
  const phase = (elapsed * rate + offset) % gleamInterval
  return (phase < 0 ? phase + gleamInterval : phase) / gleamInterval
}

export function retimeParticleOffset(elapsed, previousRate, rate, offset) {
  return (offset + elapsed * (previousRate - rate)) % gleamInterval
}

// Keep both animation tracks on the same clock. Freeze the last painted frame,
// then subtract the time spent paused from subsequent animation timestamps.
export function previewClock() {
  let held, last
  let offset = 0
  const read = (now = performance.now()) => held ?? now - offset
  return {
    read,
    frame(now) {
      last = read(now)
      return last
    },
    get paused() {
      return held !== undefined
    },
    toggle(now = performance.now()) {
      if (held === undefined) {
        held = last ?? read(now)
      } else {
        offset = now - held
        held = undefined
      }
    },
  }
}

// A temporary edit must not overwrite the user's choice to stop the preview.
export function previewPlayback(manualPause, editingGaps) {
  if (editingGaps) {
    return {
      paused: true,
      label: 'Paused for Gap Fill',
      title: manualPause
        ? 'Close “Gap Fill”, then press Play.'
        : 'Close “Gap Fill” to resume.',
    }
  }
  return manualPause
    ? {
        paused: true,
        label: 'Play',
        title: 'Resume preview.',
      }
    : {
        paused: false,
        label: 'Pause',
        title: 'Pause preview.',
      }
}

// Closing a panel for editing must not overwrite its saved expansion state.
export function panelOpenPreference(section) {
  const saved = section.dataset.paused ?? section.dataset.unavailable
  return saved === undefined ? section.open : saved === 'open'
}

export function syncPanelAvailability(section, disabled, pause = false) {
  const summary = section.firstElementChild
  const open = panelOpenPreference(section)
  if (disabled) {
    section.dataset.unavailable = open ? 'open' : 'closed'
  } else {
    delete section.dataset.unavailable
  }
  if (pause && !disabled) {
    section.dataset.paused = open ? 'open' : 'closed'
    summary.title = 'Close “Gap Fill” to unlock.'
    summary.ariaDescription = summary.title
  } else if (section.dataset.paused !== undefined) {
    delete section.dataset.paused
    summary.removeAttribute('title')
    summary.ariaDescription = null
  }
  summary.setAttribute('aria-disabled', String(disabled || pause))
  section.open = open && !disabled && !pause
}

export const railSpring =
  'linear(0, .42 12%, .84 25%, 1.035 43%, .991 61%, 1.003 78%, 1)'

export const railIsOpen = rail => rail.panel.hasAttribute('data-open')

export function setRailHeight(flyout, height) {
  flyout
    .closest('.shape-rail')
    .style.setProperty('--rail-flyout-height', height + 'px')
}

export function mountPanelControls(preferences, setPreference) {
  const desktop = matchMedia('(min-width: 1000px)')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const rails = Array.from(document.querySelectorAll('.shape-rail'), panel => ({
    panel,
    tab: panel.querySelector('.rail-tab'),
    heading: panel.querySelector('.rail-heading'),
    flyout: panel.querySelector('.rail-flyout'),
    animation: undefined,
  }))
  const easing = window.CSS.supports('animation-timing-function', railSpring)
    ? railSpring
    : 'cubic-bezier(.22, .8, .32, 1)'
  const railKey = (rail, key = rail.panel.dataset.panel) =>
    'panel-open-' + key + (desktop.matches ? '' : '-drawer')

  const timing = { duration: 190, easing }
  const body = document.querySelector('.editor-main')
  const preview = body.querySelector('.console-content')
  const bodyAnimations = []

  const railObserver = new ResizeObserver(entries => {
    for (const { borderBoxSize, target } of entries) {
      setRailHeight(target, borderBoxSize[0].blockSize)
    }
  })
  for (const rail of rails) {
    railObserver.observe(rail.flyout, { box: 'border-box' })
  }

  function setRail(rail, open, animate = true, focus = false) {
    const { flyout, heading, panel, tab } = rail
    if (!open && desktop.matches && railIsOpen(rail)) {
      setRailHeight(flyout, flyout.getBoundingClientRect().height)
    }
    const motion = animate && !reducedMotion.matches
    const from =
      motion && open && !desktop.matches
        ? getComputedStyle(flyout).translate
        : undefined
    rail.animation?.cancel()
    for (const animation of bodyAnimations) {
      animation.cancel()
    }
    bodyAnimations.length = 0
    panel.toggleAttribute('data-open', open)
    flyout.inert = !open
    tab.setAttribute('aria-expanded', String(open))
    heading.setAttribute('aria-expanded', String(open))

    if (from !== undefined) {
      rail.animation = flyout.animate(
        [{ translate: from }, { translate: '0 0' }],
        timing,
      )
    }
    if (motion && desktop.matches) {
      // The rail opens in place. Recoil from the body's previous edge and
      // counter the translation inside the preview so the logo stays still.
      const side = panel.id === 'shield-panel' ? 1 : -1
      const direction = open ? -side : side
      const recoil = [10, -5, 2, -1, 0]
      for (const element of [body, preview]) {
        const sign = element === body ? direction : -direction
        bodyAnimations.push(
          element.animate(
            recoil.map(px => ({ translate: sign * px + 'px 0' })),
            { duration: timing.duration, easing: 'ease-out' },
          ),
        )
      }
    }
    if (focus && (!open || desktop.matches)) {
      ;(open ? heading : tab).focus({ preventScroll: true })
    }
  }

  function changeRail(rail, open, animate = true, focus = false) {
    if (open && !desktop.matches) {
      for (const other of rails) {
        if (other !== rail && railIsOpen(other)) {
          setRail(other, false, animate)
          setPreference(railKey(other), false)
        }
      }
    }
    setRail(rail, open, animate, focus)
    setPreference(railKey(rail), open)
  }
  for (const rail of rails) {
    const toggle = () => changeRail(rail, !railIsOpen(rail), true, true)
    rail.tab.addEventListener('click', toggle)
    rail.heading.addEventListener('click', toggle)
  }

  const sections = document.querySelectorAll('details[data-panel]')
  function saveSection(section) {
    setPreference(
      'panel-open-' + section.dataset.panel,
      panelOpenPreference(section),
    )
  }
  for (const section of sections) {
    const previous = section.dataset.legacyPanel
    const fallback = previous
      ? readPreviewChoice(preferences, 'panel-open-' + previous, section.open)
      : section.open
    section.open = readPreviewChoice(
      preferences,
      'panel-open-' + section.dataset.panel,
      fallback,
    )
    section.addEventListener('toggle', () => saveSection(section))
    const summary = section.querySelector(':scope > summary')
    summary.addEventListener('click', event => {
      if (summary.getAttribute('aria-disabled') === 'true') {
        event.preventDefault()
      }
    })
  }
  function applyMode() {
    for (const rail of rails) {
      const previous = rail.panel.dataset.legacyPanel
      const fallback = previous
        ? readPreviewChoice(
            preferences,
            railKey(rail, previous),
            desktop.matches,
          )
        : desktop.matches
      setRail(
        rail,
        readPreviewChoice(preferences, railKey(rail), fallback),
        false,
      )
    }
  }
  desktop.addEventListener('change', applyMode)
  window.addEventListener('pagehide', () => {
    for (const section of sections) {
      saveSection(section)
    }
    for (const rail of rails) {
      setPreference(railKey(rail), railIsOpen(rail))
    }
  })
  window.addEventListener('keydown', event => {
    if (!desktop.matches && event.key === 'Escape' && !event.defaultPrevented) {
      const rail = rails.find(railIsOpen)
      if (rail) {
        changeRail(rail, false, true, true)
      }
    }
  })
  applyMode()
  return panel => {
    const rail = rails.find(entry => entry.panel === panel)
    if (rail) {
      changeRail(rail, true, false)
    }
  }
}

const previewMode = () => location.hash.slice(1)

function placedDots(part, suffix) {
  const group = document.getElementById('placed-' + part + suffix)
  return Array.from(group.children, circle => ({
    x: circle.cx.baseVal.value,
    y: circle.cy.baseVal.value,
    radius: circle.r.baseVal.value,
  }))
}

export function mountHeaderEditor({
  artworkSource,
  encoded,
  feedbackMs,
  frameBoxes,
  generatedMatches,
  saved,
  traffic,
}) {
  const fields = decodeEditorFields(encoded)
  const layoutSelect = document.getElementById('layout')
  const layoutIds = Object.keys(layouts)
  for (const id of layoutIds) {
    layoutSelect.add(new Option(layouts[id].name, id))
  }
  const storageKey = editorDesignKeys.draft
  const preferencesKey = editorDesignKeys.preferences
  const preferences = readEditorState(preferencesKey) ?? {}
  const changeHandlers = new Map()
  document.body.addEventListener('change', event =>
    changeHandlers.get(event.target)?.(),
  )
  function setEditorPreference(key, value) {
    if (preferences[key] !== value) {
      preferences[key] = value
      writeEditorState(preferencesKey, preferences)
    }
  }
  const previewPreference = (key, fallback = false) =>
    readPreviewChoice(preferences, key, fallback)
  const openRail = mountPanelControls(preferences, setEditorPreference)
  const updateTraffic = mountTraffic(
    traffic,
    preferences,
    setEditorPreference,
    animationTiming(saved, fields),
    saved.gleam,
  )
  function restoreDesign() {
    try {
      const draft = localStorage.getItem(storageKey)
      if (draft !== null) {
        return parseDesign(draft)
      }
    } catch {
      // A blocked store or an invalid draft should still allow editing.
    }
    return structuredClone(saved)
  }
  const settings = restoreDesign()
  const shieldStyle = document.getElementById('shield-style')
  const wordStyle = document.getElementById('word-style')
  wordStyle.value = settings.wordStyle ?? 'dotted'
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  if (particlePreview(previewMode()) || location.hash === '#dotted-rim') {
    settings.shieldStyle = 'rim'
  }
  if (location.hash === '#solid-shield') {
    settings.shieldStyle = 'solid'
  }
  shieldStyle.value = settings.shieldStyle ?? 'dotted'
  const shield = document.querySelector('#ref-shield').getBBox(),
    word = document.querySelector('#ref-word').getBBox()
  const boltAperture = document.querySelector('#ref-bolt').getBBox()
  const boltLight = document.getElementById('bolt-light')
  const boltVolumeColor = document.getElementById('bolt-light-color')
  const boltWindow = document.getElementById('bolt-window-color')
  const boltPlanes = Array.from(
    document.querySelectorAll('#bolt-light-sheet use'),
    use => ({
      use,
      depth: Number(use.dataset.depth),
    }),
  )
  let boltLightVisible = false
  const gap = word.x - shield.x - shield.width,
    center = shield.y + shield.height / 2
  const drawing = document.querySelector('.drawing'),
    stats = document.querySelector('.stats')
  // Every preview references the same live dots. Only the preset transforms differ.
  function shape(o) {
    const { shield: left, word: right } = layoutTransforms(o.id)
    const layer =
      shieldStyle.value === 'dotted' ? 'shield-dots' : 'mixed-shield'
    const shieldId = layer + (o.scale === 1 ? '' : '-larger')
    const rim = wordStyle.value === 'rim' ? ' rim-particles' : ''
    const dots = `<use class="shield-art" href="#${shieldId}" transform="${left}"/><use class="letters-art" href="#vector-word" transform="${right}"/>`
    // Draw the reference first, particles over it, and the tracing above both.
    return `<use class="original-shield" href="#original-shield-${o.id}"/>
      <use class="original-word" href="#original-word-${o.id}"/>
      <g class="dot-art">${dots}</g>
      <use class="original-shield-overlap" href="#original-shield-overlap" transform="${left}"/>
      <use href="#bolt-light" transform="${left}"/>
      <use class="logo-outline shield-outline" href="#shield-outline" transform="${left}"/>
      <use class="logo-outline word-outline" href="#word-outline" transform="${right}"/>
      <use class="word-particles${rim}" href="#word-particles" transform="${right}"/>
      <g class="trace trace-shield" transform="${left}"><use href="#ref-shield"/><use href="#ref-bolt"/></g>
      <use class="trace trace-word" href="#ref-word" transform="${right}"/>`
  }
  const columnSelect = document.getElementById('columns')
  const headerLogo = document.getElementById('header-logo')
  const generatedLogo = document.getElementById('generated-header-logo')
  const previewView = generatedLogo.closest('#view')
  const generated = mountPreviewLogo(
    previewView,
    generatedLogo,
    generatedLogo.closest('.help-preview'),
    { repeatGleam: true },
  )
  const modeButton = document.getElementById('fallback-toggle')
  const icons = [...modeButton.querySelectorAll('[data-mode]')]
  function nextIcon(mode) {
    const index = icons.findIndex(icon => icon.dataset.mode === mode)
    return icons[(index + 1) % icons.length]
  }
  function linkedMode() {
    if (location.hash === '#compact') {
      return 'compact'
    }
    return ['#text', '#sextants'].includes(location.hash) ? 'block' : undefined
  }
  function savedMode() {
    const mode = preferences['logo-mode']
    if (
      mode === 'text' ||
      (mode === undefined &&
        (previewPreference('block-fallback') ||
          previewPreference('text-fallback')))
    ) {
      return 'block'
    }
    return icons.some(icon => icon.dataset.mode === mode) ? mode : 'image'
  }
  function setHeaderMode(mode) {
    previewView.dataset.mode = mode
    for (const icon of icons) {
      icon.toggleAttribute('hidden', icon.dataset.mode !== mode)
    }
    modeButton.title = nextIcon(mode).dataset.label
    modeButton.setAttribute('aria-label', modeButton.title)
    unicodeBlockFallback.show(mode === 'block')
    queueHeaderSync()
  }
  modeButton.addEventListener('click', () => {
    if (linkedMode()) {
      const url = new URL(location.href)
      url.hash = ''
      history.replaceState(history.state, '', url)
    }
    const mode = nextIcon(previewView.dataset.mode).dataset.mode
    setEditorPreference('logo-mode', mode)
    setHeaderMode(mode)
  })
  const savedKey = JSON.stringify(saved)
  let headerSyncPending = false
  function queueHeaderSync() {
    if (headerSyncPending) {
      return
    }
    headerSyncPending = true
    queueMicrotask(() => {
      headerSyncPending = false
      const image = previewView.dataset.mode === 'image'
      const useGenerated =
        image &&
        generatedMatches &&
        !editingGaps &&
        columns === headerImageColumns &&
        !previewMode() &&
        !previewParts.some(isOriginal) &&
        JSON.stringify(parseDesign(JSON.stringify(exportDesign()))) === savedKey
      if (generatedLogo.hidden === useGenerated) {
        generatedLogo.hidden = !useGenerated
        if (useGenerated) {
          generated.animateLogo()
        } else {
          generated.stopLogo()
        }
      }
      slot.hidden = useGenerated || !image
      columnSelect.closest('.preview-choice').hidden = !image
      generated.setPaused(clock.paused)
    })
  }
  previewView.addEventListener('toggle', queueHeaderSync)
  const widths = [20, 30, headerImageColumns]
  const slot = headerLogo.parentElement
  const widthKey = 'socket-cli.header-editor.columns.v1'
  let columns = headerImageColumns
  try {
    const width = Number(localStorage.getItem(widthKey))
    if (widths.includes(width)) {
      columns = width
    }
  } catch {
    /* The standalone editor can run with storage blocked. */
  }
  function setWidth(width) {
    columns = width
    headerLogo.style.width = (100 * width) / headerImageColumns + '%'
    columnSelect.value = String(width)
    queueHeaderSync()
  }
  for (const width of widths) {
    columnSelect.add(new Option(String(width), String(width)))
  }
  changeHandlers.set(columnSelect, () => {
    setWidth(Number(columnSelect.value))
    try {
      localStorage.setItem(widthKey, columnSelect.value)
    } catch {
      /* Storage is optional. */
    }
  })
  const num = guidePixels
  const partLength = (part, length) =>
    guidePixels(length, part === 'word' ? 1 : layouts[settings.layout].scale)
  const updateLengths = []
  function select(requested) {
    // Only interpolate the built-in preset IDs into SVG references.
    const id = layoutIds.find(key => key === requested) ?? 'official'
    settings.layout = id
    for (const update of updateLengths) {
      update()
    }
    updateTiming()
    layoutSelect.value = id
    const o = { ...layouts[id], id },
      w = shield.width * o.scale,
      h = shield.height * o.scale,
      g = gap * o.gap,
      total = w + g + word.width
    const left = shield.x,
      right = left + w,
      wordLeft = right + g
    const transforms = layoutTransforms(id)
    drawing.innerHTML =
      shape(o) +
      guide(left, 36, left + total, 36) +
      label(left + total / 2, 39.5, num(total)) +
      guide(right, 3, wordLeft, 3) +
      label(right + g / 2, 1.2, num(g)) +
      guide(-2.75, center - h / 2, -2.75, center + h / 2) +
      `<g class="gap-guide" data-gap-guide="shield" transform="${transforms.shield}"/>
        <g class="gap-guide" data-gap-guide="word" transform="${transforms.word}"/>`
    refreshGapGuides()
    headerLogo.setAttribute('viewBox', frameBoxes[id])
    headerLogo.innerHTML = shape(o)
    setWidth(columns)
    stats.innerHTML = [
      ['Shield', num(w) + ' × ' + num(h)],
      ['Shield to Letters', num(g)],
      ['Letters', num(word.width) + ' × ' + num(word.height)],
      ['Logomark', num(total) + ' × ' + num(h)],
    ]
      .map(
        ([k, v]) =>
          '<div><dt>' + k + '</dt><dd>' + v + pixelUnit + '</dd></div>',
      )
      .join('')
  }
  changeHandlers.set(layoutSelect, () => {
    select(layoutIds[layoutSelect.selectedIndex])
    syncParticles()
    persistDesign()
  })

  const shieldControls = document.getElementById('shield-controls')
  const wordControls = document.getElementById('word-controls')
  const save = document.getElementById('save')
  const resetHistoryKey = editorDesignKeys.resetHistory
  const pendingResets = new Map()
  let pendingDesign = false
  function persistDesign() {
    queueHeaderSync()
    pendingDesign = false
    unicodeBlockFallback.refresh()
    try {
      if (
        !previewParts.some(hasShapeChanges) &&
        settings.layout === saved.layout &&
        settings.blockFallback.every(
          (row, i) => row === saved.blockFallback[i],
        ) &&
        settings.textShield.every((row, i) => row === saved.textShield[i])
      ) {
        localStorage.removeItem(storageKey)
      } else {
        localStorage.setItem(storageKey, JSON.stringify(settings))
      }
    } catch {
      // Editing and downloading the design also work without storage.
    }
  }
  const familyParts = { shield: ['shield', 'bolt'], word: ['word'] }
  const previewParts = Object.keys(familyParts)
  const partControls = key =>
    Object.fromEntries(
      previewParts.map(part => [
        part,
        document.getElementById(key + '-' + part),
      ]),
    )
  const resets = partControls('reset')
  const originals = partControls('original')
  const guides = partControls('guide')
  const gleams = partControls('gleam')
  function isOriginal(part) {
    const input = originals[part === 'bolt' ? 'shield' : part]
    return !input.disabled && input.checked
  }
  function syncUnderlays() {
    for (const part of previewParts) {
      document.body.classList.toggle('show-original-' + part, isOriginal(part))
    }
  }
  // Playback is local to the preview. Keep the exported animation settings intact.
  const playback = document.getElementById('preview-playback')
  const clock = previewClock()
  const pausedFrame = preferences.pausedFrame
  if (Number.isFinite(pausedFrame?.gleam) && pausedFrame.gleam >= 0) {
    clock.toggle(0)
  }
  let editingGaps = false
  let motion = previewPlayback(clock.paused, editingGaps)
  const gleamEnabled = () =>
    !editingGaps && (gleams.shield.checked || gleams.word.checked)
  const readPartChoice = (key, part, fallback = false, previous = key) =>
    previewPreference(key + '-' + part, previewPreference(previous, fallback))
  function syncGuide(part) {
    const input = guides[part]
    document.body.classList.toggle(
      'show-guide-' + part,
      input.checked && !input.disabled,
    )
  }
  for (const part of previewParts) {
    const input = guides[part]
    input.checked = readPartChoice('guide', part, false, 'outline')
    syncGuide(part)
    changeHandlers.set(input, () => {
      setEditorPreference('guide-' + part, input.checked)
      syncGuide(part)
      updateReset()
    })
    originals[part].checked = readPartChoice(
      'original',
      part,
      previewMode() === 'original-gleam-preview',
    )
  }
  const gleamGroups = new Map()
  const wordGleam = document.getElementById('word-gleam')
  const originalWordGleam = document.getElementById('original-word-gleam')
  const wordGleamCenter = word.y + word.height / 2
  const wordShear = -wordGleam.gradientTransform.baseVal.getItem(0).matrix.c
  const wordGleamOffset = -wordShear * wordGleamCenter
  const speedPanels = partControls('gleam-speed')
  const speedInputs = partControls('gleam-rate')
  const speedOutputs = partControls('gleam-rate-value')
  const textTracks = { shield: [], word: [] }
  function gleamRates() {
    const rates = {}
    for (const part of previewParts) {
      if (gleams[part].checked) {
        rates[part] = speedInputs[part].valueAsNumber / 100
      }
    }
    return rates
  }
  let timer, gleamFrame, started, sweepStarted
  for (const part of previewParts) {
    const input = speedInputs[part]
    const output = speedOutputs[part]
    const key = 'gleam-speed-' + part
    const designRate = settings.gleam?.[part]
    const defaultRate = saved.gleam?.[part]
    if (defaultRate !== undefined) {
      input.defaultValue = String(Math.round(defaultRate * 100))
    }
    const savedSpeed =
      preferences[key] ??
      preferences['gleam-speed'] ??
      (designRate === undefined ? undefined : designRate * 100)
    if (Number.isFinite(savedSpeed)) {
      input.value = savedSpeed
    }
    showSliderValue(input, output)
    input.addEventListener('input', () => {
      setEditorPreference(key, input.valueAsNumber)
      updateReset()
      updateTiming()
      showSliderValue(input, output)
    })
  }
  let previewTiming = gleamSweep(
    { layout: settings.layout, gleam: gleamRates() },
    fields,
  )
  function indexDots(group, scale, part = 'shield') {
    // Cache positions and resting colors when geometry changes, outside the frame loop.
    const dots = Array.from(group.querySelectorAll('circle'), dot => {
      const fill = dot.getAttribute('fill')
      const channels = fill.startsWith('#')
        ? (fill === '#fff' ? 'ffffff' : fill.slice(1))
            .match(/../g)
            .map(channel => Number.parseInt(channel, 16))
        : fill.match(/\d+/g).map(Number)
      const x = dot.cx.baseVal.value * scale
      const column =
        ((x - shield.x) / (word.x + word.width - shield.x)) *
        (headerColumns - 1)
      return {
        dot,
        column,
        channels,
        pale: Math.max(...channels) - Math.min(...channels) < 60,
      }
    })
    gleamGroups.set(group, { dots, part })
  }
  function moveGleam(gradient, position, columnWidth, offset = 0) {
    const x = Number.isFinite(position)
      ? shield.x + position * columnWidth - offset
      : -100
    gradient.setAttribute('x1', x - gleamRadius * columnWidth)
    gradient.setAttribute('x2', x + gleamRadius * columnWidth)
  }
  const span = word.x + word.width - shield.x
  const editedColumnWidth = span / (headerColumns - 1)
  const originalColumnWidth = () =>
    (headerLogo.viewBox.baseVal.width - 2) / (headerColumns - 1)
  function boltLightAt(position) {
    const columnWidth = isOriginal('shield')
      ? originalColumnWidth()
      : editedColumnWidth
    const scale = layouts[settings.layout].scale
    return projectBoltLight(
      boltAperture,
      (shield.x + position * columnWidth) / scale,
    )
  }
  function paintGleam(elapsed) {
    const position = gleamPosition(elapsed)
    const wordPosition = gleams.word.checked ? position : NaN
    const shieldPosition = gleams.shield.checked ? position : NaN
    const width = editedColumnWidth
    const originalWidth = originalColumnWidth()

    const wordWidth = isOriginal('word') ? originalWidth : width
    moveGleam(
      wordGleam,
      wordPosition,
      wordWidth,
      wordOffset(settings.layout) + wordGleamOffset,
    )
    moveGleam(originalWordGleam, wordPosition, originalWidth, wordGleamOffset)
    moveGleam(
      document.getElementById('original-gleam'),
      shieldPosition,
      originalWidth,
    )
    moveGleam(
      document.getElementById('original-shield-gleam'),
      shieldPosition,
      originalWidth,
    )
    const shieldWidth = isOriginal('shield') ? originalWidth : width
    const shieldScale = layouts[settings.layout].scale
    moveGleam(
      document.getElementById('particle-shield-gleam'),
      shieldPosition,
      shieldWidth / shieldScale,
    )
    const light = boltLightAt(shieldPosition)
    if (light) {
      boltLight.setAttribute('opacity', light.opacity.toFixed(3))
      boltWindow.setAttribute('x1', light.left.toFixed(3))
      boltWindow.setAttribute('x2', light.right.toFixed(3))
      boltVolumeColor.setAttribute(
        'gradientTransform',
        boltLightGradientTransform(light),
      )
      for (const { depth, use } of boltPlanes) {
        use.setAttribute('transform', boltProjectionTransform(light, depth))
      }
    } else if (boltLightVisible) {
      boltLight.setAttribute('opacity', '0')
    }
    boltLightVisible = light !== undefined
    for (const variant of ['official', 'larger']) {
      const gradient = document.getElementById('shield-gleam-' + variant)
      if (gradient) {
        const columnWidth = width / layouts[variant].scale
        moveGleam(gradient, shieldPosition, columnWidth)
        moveGleam(
          document.getElementById('bolt-gleam-' + variant),
          shieldPosition,
          columnWidth,
        )
      }
    }
    for (const { dots, part } of gleamGroups.values()) {
      if (part === 'word') {
        paintDotGleam(dots, wordPosition, wordShear / width, wordGleamCenter)
      } else {
        paintDotGleam(dots, shieldPosition)
      }
    }
  }
  function stopGleam() {
    clearTimeout(timer)
    cancelAnimationFrame(gleamFrame)
  }
  function tick(timestamp) {
    const now = clock.frame(timestamp)
    const { base, cycleMs, sweep } = previewTiming
    const phase = (now - sweepStarted) % cycleMs
    paintGleam(mapGleamPhase(phase, sweep, base))
    if (!particleLayers.length || clock.paused) {
      paintTextFallback(now)
    }
    if (clock.paused) {
      return
    }
    if (phase < sweep.duration) {
      gleamFrame = requestAnimationFrame(tick)
    } else {
      timer = setTimeout(tick, cycleMs - phase)
    }
  }
  const particlePanels = {
    shield: document.getElementById('particle-shield-settings'),
    word: document.getElementById('particle-word-settings'),
  }
  const particleToggles = Object.fromEntries(
    Object.keys(particlePanels).map(part => [
      part,
      document.getElementById('animate-' + part),
    ]),
  )
  const particlePreferenceKey = editorDesignKeys.particles
  const particleChoices = {}
  for (const part of Object.keys(particlePanels)) {
    if (typeof preferences['particles-' + part] === 'boolean') {
      particleChoices[part] = preferences['particles-' + part]
      continue
    }
    try {
      const savedChoice = sessionStorage.getItem(
        particlePreferenceKey + '.' + part,
      )
      if (savedChoice !== null) {
        particleChoices[part] = savedChoice === 'on'
      } else if (sessionStorage.getItem(particlePreferenceKey) === 'on') {
        particleChoices[part] = true
      }
    } catch {
      /* Storage is optional. */
    }
  }
  function applyParticleChoices() {
    const defaultOn = particlePreview(previewMode()) && !reducedMotion.matches
    for (const [part, toggle] of Object.entries(particleToggles)) {
      toggle.checked =
        particleChoices[part] ?? settings.particles[part].animate ?? defaultOn
    }
  }
  applyParticleChoices()
  const animatedDots = document.getElementById('animated-shield-dots')
  const wordParticles = document.getElementById('word-particles')
  const originalBorder = document.getElementById('original-particle-border')
  const vectorWord = document.getElementById('vector-word')
  const particleLayers = []
  const sample = { x: 0, y: 0, radius: 0, opacity: 0 }
  const dirtyPaths = new Set()
  const particleTiming = Object.fromEntries(
    previewParts.map(part => [
      part,
      {
        rate: settings.particles[part].speed ?? particleSpeedRange.default,
        offset: 0,
      },
    ]),
  )
  let particleFrame, particleEpoch, restoreShield, wordGeometry
  let particleElapsedAtEpoch = 0
  if (clock.paused) {
    const elapsed = pausedFrame.particleElapsed
    particleElapsedAtEpoch =
      Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : 120
  }
  function particleElapsed(now) {
    return particleEpoch === undefined
      ? 0
      : Math.max(0, now - particleEpoch) + particleElapsedAtEpoch
  }
  const unicodeBlockFallback = mountUnicodeBlockFallback({
    onShow: () => paintTextFallback(),
    wordShear,
    imageSlot: slot,
    settings,
    saved: generatedMatches ? saved : undefined,
    fields,
    source: artworkSource,
  })
  function paintTextFallback(now = clock.read()) {
    if (previewView.dataset.mode !== 'block' || document.hidden) {
      return
    }
    const { base, cycleMs, splitColumn, sweep } = previewTiming
    const playingGleam = gleamEnabled() && sweepStarted !== undefined
    const phase = playingGleam ? (now - sweepStarted) % cycleMs : sweep.duration
    const activity = gleamActivity(phase, sweep.duration)
    const particle = part => {
      const { offset, rate } = particleTiming[part]
      const tracks = editingGaps ? [] : textTracks[part]
      return {
        tracks,
        phase:
          tracks.length && particleEpoch !== undefined
            ? particleMotionPhase(now - particleEpoch, rate, offset)
            : undefined,
      }
    }
    const shieldParticles = particle('shield')
    const wordParticles = particle('word')
    const position =
      gleamPosition(mapGleamPhase(phase, sweep, base)) / (headerColumns - 1)
    const shieldGleam = playingGleam && gleams.shield.checked
    const bolt =
      shieldGleam && activity ? textBoltSource(settings, fields) : undefined
    unicodeBlockFallback.paint(
      position,
      activity,
      splitColumn / (headerColumns - 1),
      shieldParticles,
      wordParticles,
      {
        shieldGleam,
        shieldParticles: shieldParticles.phase !== undefined,
        wordParticles: wordParticles.phase !== undefined,
        wordGleam: playingGleam && gleams.word.checked,
      },
      bolt &&
        mapBoltLight(
          bolt.shield,
          projectBoltLight(bolt.aperture, bolt.start + position * bolt.span),
        ),
      particleElapsed(now),
    )
  }
  function addParticleLayer(target, build, markup, part, dotted = false) {
    const tracks = build()
    if (dotted && tracks.length > 750) {
      // Thousands of individual SVG nodes are expensive to update in five previews.
      // Draw a single path per opacity level when the dot grid is dense.
      const mask = target.id + '-mask'
      const bounds = 'x="-2" y="0" width="100" height="36"'
      const color =
        part === 'word' ? wordRimParticleColor : 'url(#particle-shield-color)'
      const highlight = part === 'word' ? 'word-gleam' : 'particle-shield-gleam'
      target.innerHTML = `<mask id="${mask}" maskUnits="userSpaceOnUse" ${bounds} fill="white"></mask>
        <g mask="url(#${mask})"><rect ${bounds} fill="${color}"/><rect ${bounds} fill="url(#${highlight})"/></g>`
      const levels = 8
      const paths = []
      const segments = Array.from({ length: levels }, () => [])
      for (let i = 0; i < levels; i++) {
        const path = document.createElementNS(
          'http://www.w3.org/2000/svg',
          'path',
        )
        path.setAttribute('opacity', (i + 1) / levels)
        target.firstElementChild.append(path)
        paths.push(path)
      }
      particleLayers.push({ build, tracks, paths, segments, part })
      return
    }
    target.innerHTML = markup(tracks)
    const circles = Array.from(target.querySelectorAll('circle'), circle => ({
      x: circle.cx.baseVal,
      y: circle.cy.baseVal,
      radius: circle.r.baseVal,
      style: circle.style,
      opacity: -1,
    }))
    particleLayers.push({ build, tracks, circles, part })
  }
  function paintDenseParticles({ paths, segments, tracks }, phase, boundary) {
    const levels = paths.length
    for (let i = 0; i < levels; i++) {
      segments[i].length = 0
    }
    for (let i = 0; i < tracks.length; i++) {
      sampleParticle(tracks[i], phase, sample, boundary)
      const level = Math.round(sample.opacity * levels)
      if (!level || sample.radius === 0) {
        continue
      }
      const r = sample.radius.toFixed(2)
      const width = (2 * sample.radius).toFixed(2)
      const x = (sample.x - sample.radius).toFixed(2)
      const y = sample.y.toFixed(2)
      segments[level - 1].push(
        `M${x} ${y}a${r} ${r} 0 1 0 ${width} 0a${r} ${r} 0 1 0 -${width} 0Z`,
      )
    }
    for (let i = 0; i < levels; i++) {
      paths[i].setAttribute('d', segments[i].join(''))
    }
  }
  function updateParticleSpeed(part, rate) {
    const timing = particleTiming[part]
    if (particleEpoch !== undefined && timing.rate !== rate) {
      timing.offset = retimeParticleOffset(
        clock.read() - particleEpoch,
        timing.rate,
        rate,
        timing.offset,
      )
    }
    timing.rate = rate
    updateTiming()
  }
  function advanceParticles(timestamp) {
    const now = clock.frame(timestamp)
    const elapsed = Math.max(0, now - particleEpoch)
    for (let layer = 0; layer < particleLayers.length; layer++) {
      const entry = particleLayers[layer]
      const { offset, rate } = particleTiming[entry.part]
      const phase = particleMotionPhase(elapsed, rate, offset)
      if (dirtyPaths.has(entry.part)) {
        entry.tracks = entry.build()
      }
      const boundary =
        entry.part === 'word' && wordStyle.value !== 'rim'
          ? fields.word
          : undefined
      if (entry.paths) {
        paintDenseParticles(entry, phase, boundary)
        continue
      }
      const { circles, tracks } = entry
      for (let i = 0; i < tracks.length; i++) {
        sampleParticle(tracks[i], phase, sample, boundary)
        const circle = circles[i]
        circle.x.value = sample.x
        circle.y.value = sample.y
        circle.radius.value = sample.radius
        if (circle.opacity !== sample.opacity) {
          circle.opacity = sample.opacity
          circle.style.opacity = sample.opacity
        }
      }
    }
    dirtyPaths.clear()
    paintTextFallback(now)
    if (!clock.paused) {
      particleFrame = requestAnimationFrame(advanceParticles)
    }
  }
  function wordInk() {
    return (baseInk.get('word') ?? []).concat(placedInk.get('word') ?? [])
  }
  function syncParticleControls() {
    const active = {}
    for (const [part, panel] of Object.entries(particlePanels)) {
      const enabled = !panel.disabled && particleToggles[part].checked
      for (const slider of panel.querySelectorAll('input[type="range"]')) {
        slider.disabled = !enabled || motion.paused
      }
      active[part] = enabled && !document.hidden && !editingGaps
    }
    return active
  }
  function syncParticles() {
    cancelAnimationFrame(particleFrame)
    particleLayers.length = 0
    textTracks.shield = []
    textTracks.word = []
    dirtyPaths.clear()
    restoreShield?.()
    restoreShield = undefined
    gleamGroups.delete(animatedDots)
    gleamGroups.delete(wordParticles)
    const dottedWord = wordStyle.value === 'dotted'
    const rimWord = wordStyle.value === 'rim'
    const active = syncParticleControls()
    document.body.classList.toggle('show-shield-particles', active.shield)
    document.body.classList.toggle(
      'show-word-particles',
      dottedWord || rimWord || active.word,
    )
    document.body.classList.toggle(
      'show-word-rim-motion',
      active.word && rimWord,
    )
    if (rimWord) {
      const stroke = active.word
        ? wordRimCoreStroke +
          1.25 * dotRadius('word', settings.word.size, 'official')
        : wordRimCoreStroke
      vectorWord
        .querySelector('#word-rim-mask use')
        .setAttribute('stroke-width', stroke)
    }
    if (active.word) {
      let build
      if (dottedWord) {
        build = prepareDottedWordParticleTracks(
          fields.word,
          settings.word,
          wordInk(),
        )
      } else if (rimWord) {
        const rim = prepareWordRimParticleTracks(
          fields.word,
          wordGeometry.dots,
          settings.word.size,
        )
        build = options => {
          const { core, tracks } = rim(options)
          return tracks.concat(core)
        }
      } else {
        const { size, taper } = settings.word
        const edge = wordRimDots(fields.word, size, taper)
        build = options => wordParticleTracks(edge, options)
      }
      addParticleLayer(
        wordParticles,
        () => {
          const tracks = build(settings.particles.word)
          textTracks.word = mapWordParticles(fields.word, tracks, settings)
          return tracks
        },
        tracks =>
          tracks
            .map(({ radius, x, y }) =>
              dotSvg('word', x, y, radius, wordRimParticleColor),
            )
            .join(''),
        'word',
        true,
      )
    } else if (dottedWord || rimWord) {
      const ink = dottedWord
        ? wordInk().map(dot => fitRestingParticle(fields.word, dot))
        : wordGeometry.dots
      wordParticles.innerHTML = ink
        .map(({ radius, x, y }) =>
          dotSvg('word', x, y, radius, wordRimParticleColor),
        )
        .join('')
    }
    if (rimWord) {
      const marks = wordInk().slice(wordGeometry.dots.length)
      wordParticles.insertAdjacentHTML(
        'beforeend',
        marks
          .map(dot => {
            const { radius, x, y } = fitRestingParticle(fields.word, dot)
            return dotSvg('word', x, y, radius, wordRimParticleColor)
          })
          .join(''),
      )
    }
    if (
      (active.word || dottedWord || rimWord) &&
      !wordParticles.querySelector('mask')
    ) {
      indexDots(wordParticles, 1, 'word')
    }
    if (!active.shield && !active.word) {
      paintTextFallback()
      if (clock.paused && editingGaps) {
        return
      }
      particleEpoch = undefined
      particleElapsedAtEpoch = 0
      for (const part of previewParts) {
        particleTiming[part].offset = 0
      }
      return
    }

    if (active.shield) {
      const { layout } = settings
      const scale = layouts[layout].scale
      const variant = scale === 1 ? 'official' : 'larger'
      const textDotted = shieldStyle.value === 'dotted'
      const dotted = !isOriginal('shield') && textDotted
      const suffix = scale === 1 ? '' : '-larger'
      const dottedInk = textDotted
        ? (baseInk.get('shield' + suffix) ?? []).concat(
            placedInk.get('shield' + suffix) ?? [],
          )
        : undefined
      let target
      if (isOriginal('shield')) {
        target = originalBorder
      } else if (dotted) {
        const grid = document.getElementById('shield-grid' + suffix)
        const marks = document.getElementById('shield-marks' + suffix)
        grid.setAttribute('href', '#animated-shield-dots')
        marks.setAttribute('visibility', 'hidden')
        restoreShield = () => {
          grid.setAttribute('href', '#shield-circles' + suffix)
          marks.removeAttribute('visibility')
        }
        target = animatedDots
      } else {
        target = document.getElementById('rim-' + variant)
        restoreShield = () =>
          updateVectorShield(
            variant,
            dotRadius('shield', settings.shield.size, layout),
          )
      }
      const build = prepareShieldParticleTracks(
        fields,
        settings,
        dotted,
        dotted ? dottedInk : undefined,
      )
      const buildText =
        textDotted === dotted
          ? build
          : prepareShieldParticleTracks(fields, settings, textDotted, dottedInk)
      const radius = dotRadius('shield', settings.shield.size, layout)
      let coreInset
      addParticleLayer(
        target,
        () => {
          const options = settings.particles.shield
          const model = build(options)
          const textModel = buildText === build ? model : buildText(options)
          const tracks = model.tracks.concat(model.core)
          textTracks.shield = mapShieldParticles(
            fields.shield,
            textModel === model
              ? tracks
              : textModel.tracks.concat(textModel.core),
            settings,
          )
          coreInset = model.coreInset
          if (target !== originalBorder) {
            return tracks
          }
          // Move the launch band over the solid contour so dots can visibly
          // drift away from it when the full original artwork is showing.
          const centerX = fields.shield.x + fields.shield.width / (2 * density)
          const centerY = fields.shield.y + fields.shield.height / (2 * density)
          const offset = shieldRimPitch(radius)
          for (let i = 0; i < model.tracks.length; i++) {
            const track = model.tracks[i]
            const x = track.x - centerX
            const y = track.y - centerY
            const scale = offset / Math.hypot(x, y)
            track.x += x * scale
            track.y += y * scale
          }
          return model.tracks
        },
        tracks => {
          if (dotted) {
            return tracks
              .map(({ radius, x, y }) => dotSvg('shield', x, y, radius))
              .join('')
          }
          const dots = '<circle/>'.repeat(tracks.length)
          if (target === originalBorder) {
            return dots
          }
          return (
            `<use href="#shield-contour" fill="white" stroke="black" stroke-width="${2 * coreInset}" stroke-linejoin="round"/>
          <use href="#vector-bolt" stroke="white" stroke-width="${2 * radius}" stroke-linejoin="round"/>` +
            dots
          )
        },
        'shield',
        dotted,
      )
      if (dotted && !animatedDots.querySelector('mask')) {
        indexDots(animatedDots, scale)
      }
    }
    particleEpoch ??=
      gleamEnabled() && Number.isFinite(started) ? started : clock.read()
    advanceParticles()
  }
  function syncAnimationFrames() {
    if (document.hidden || clock.paused) {
      stopGleam()
      cancelAnimationFrame(particleFrame)
      return
    }
    if (particleLayers.length) {
      advanceParticles()
    }
    if (gleamEnabled()) {
      tick()
    }
  }
  document.addEventListener('visibilitychange', syncAnimationFrames)
  for (const [part, toggle] of Object.entries(particleToggles)) {
    changeHandlers.set(toggle, () => {
      particleChoices[part] = toggle.checked
      setEditorPreference('particles-' + part, toggle.checked)
      updateReset()
      updateTiming()
      syncParticles()
    })
  }
  function updateGleam() {
    updateTiming(false)
    for (const part of previewParts) {
      speedPanels[part].inert = !gleams[part].checked
    }
    stopGleam()
    if (gleamEnabled()) {
      started ??= particleEpoch ?? clock.read()
      sweepStarted ??= started
      tick()
    } else {
      if (!clock.paused || !editingGaps) {
        started = sweepStarted = undefined
      }
      paintGleam(-1)
    }
    paintTextFallback()
  }
  function syncOriginal() {
    syncUnderlays()
    drawing.querySelector('.brush-ring')?.remove()
    syncParticles()
    syncBrushTools()
  }
  function changeOriginal(part, checked) {
    const key = part === 'bolt' ? 'shield' : part
    originals[key].checked = checked
    setEditorPreference('original-' + key, checked)
    updateReset()
    syncOriginal()
    updateGleam()
  }
  for (const part of previewParts) {
    const original = originals[part]
    const gleam = gleams[part]
    changeHandlers.set(original, () => changeOriginal(part, original.checked))
    changeHandlers.set(gleam, () => {
      setEditorPreference('gleam-' + part, gleam.checked)
      updateReset()
      updateGleam()
    })
  }
  const inputHandlers = new Map()
  document.body.addEventListener('input', event => {
    inputHandlers.get(event.target)?.update()
    unicodeBlockFallback.refresh()
  })
  const painters = {}
  const brushGrids = {}
  const baseInk = new Map()
  const placedInk = new Map()
  const gapInk = new Map()
  function brushSuffix(part) {
    return part !== 'word' && layouts[settings.layout].scale !== 1
      ? '-larger'
      : ''
  }
  function occupiedDots(part, suffix, withMarks) {
    const names = familyParts[brushFamily(part)]
    const ink = names.flatMap(name => baseInk.get(name + suffix) ?? [])
    if (withMarks) {
      for (const name of names) {
        ink.push(...placedDots(name, suffix))
      }
    }
    return ink
  }
  function refreshGapGuides() {
    for (const family of previewParts) {
      const overlay = drawing.querySelector('[data-gap-guide="' + family + '"]')
      if (!overlay) {
        continue
      }
      if (!previewPreference('show-gaps-' + family)) {
        overlay.replaceChildren()
        continue
      }
      overlay.innerHTML = familyParts[family]
        .filter(part => canBrushPart(settings, part))
        .map(part => {
          const grid = brushGrids[part]?.()
          if (!grid) {
            return ''
          }
          const suffix = brushSuffix(part)
          return renderGapGuide(
            grid,
            settings[part].taper,
            brush.fillPercent,
            gapInk.get(part + suffix) ?? [],
            placedDots(part, suffix),
          )
        })
        .join('')
    }
  }
  function repaintMarks(part, suffix) {
    const ink = occupiedDots(part, suffix, false)
    const layer = brushFamily(part)
    for (const name of familyParts[layer]) {
      const group = document.getElementById('placed-' + name + suffix)
      const start = ink.length
      group.innerHTML = renderPlacedDots(
        name,
        settings[name].placed ?? [],
        fields[layer],
        ink,
      )
      placedInk.set(name + suffix, ink.slice(start))
      indexDots(group, suffix ? layouts.larger.scale : 1, layer)
    }
    if (suffix === brushSuffix(part)) {
      refreshGapGuides()
    }
  }
  // These controls also have values when the effect is off. Preserve them
  // for Cancel without enabling disabled effects in the exported design.
  function effectControls(part) {
    return {
      gleam: gleams[part],
      'gleam-speed': speedInputs[part],
      particles: particleToggles[part],
      original: originals[part],
      guide: guides[part],
    }
  }
  function effectValues(part, defaults = false) {
    const values = {}
    for (const [name, input] of Object.entries(effectControls(part))) {
      values[name] =
        input.type === 'range'
          ? Number(defaults ? input.defaultValue : input.value)
          : defaults
            ? input.defaultChecked
            : input.checked
    }
    return values
  }
  for (const part of previewParts) {
    gleams[part].defaultChecked = saved.gleam?.[part] !== undefined
    particleToggles[part].defaultChecked = Boolean(
      saved.particles[part].animate,
    )
  }
  function restoreEffects(part, effects) {
    const values = effectValues(part, true)
    for (const [name, input] of Object.entries(effectControls(part))) {
      const value = effects?.[name]
      if (input.type === 'range') {
        input.value = Number.isFinite(value) ? value : values[name]
        showSliderValue(input, speedOutputs[part])
      } else {
        input.checked = typeof value === 'boolean' ? value : values[name]
      }
      preferences[name + '-' + part] =
        input.type === 'range' ? input.valueAsNumber : input.checked
    }
    particleChoices[part] = particleToggles[part].checked
    writeEditorState(preferencesKey, preferences)
    syncGuide(part)
  }
  function hasEffectChanges(family) {
    for (const input of Object.values(effectControls(family))) {
      if (
        input.type === 'range'
          ? input.value !== input.defaultValue
          : input.checked !== input.defaultChecked
      ) {
        return true
      }
    }
    return false
  }
  function hasShapeChanges(family) {
    for (const suffix of [
      'Style',
      'Outline',
      'OutlineAlignment',
      'OutlineColor',
    ]) {
      const key = family + suffix
      if (settings[key] !== saved[key]) {
        return true
      }
    }
    for (const [input, handler] of inputHandlers) {
      if (handler.family === family && input.value !== input.defaultValue) {
        return true
      }
    }
    return familyParts[family].some(
      part =>
        settings[part].brush !== saved[part].brush ||
        JSON.stringify(settings[part].placed) !==
          JSON.stringify(saved[part].placed),
    )
  }
  function updateReset() {
    queueHeaderSync()
    const now = Date.now()
    for (const family of previewParts) {
      const reset = resets[family]
      const pending = pendingResets.get(family)
      const seconds = pending ? countdownSeconds(pending.expiresAt, now) : 0
      reset.disabled =
        !seconds && !hasShapeChanges(family) && !hasEffectChanges(family)
      const label = seconds ? `Cancel (${seconds}s)` : 'Reset'
      if (reset.textContent === label && reset.title) {
        continue
      }
      reset.textContent = label
      reset.title = seconds
        ? 'Restore previous settings'
        : 'Reset style, outline, dots, fills, guides and motion.'
      reset.toggleAttribute('data-cancel', seconds > 0)
      const name = family === 'shield' ? 'Shield' : 'Letters'
      reset.setAttribute(
        'aria-label',
        seconds ? `Cancel ${name} reset` : `Reset ${name}`,
      )
    }
  }
  function updateVectorShield(variant, radius) {
    const suffix = variant === 'larger' ? '-larger' : ''
    const group = document.getElementById('mixed-shield' + suffix)
    if (shieldStyle.value === 'dotted') {
      group.replaceChildren()
      return
    }
    const art = renderVectorShield(
      shieldStyle.value,
      fields.shield,
      radius,
      'rim-' + variant,
      settings.shield.edgeTaper,
    )
    const existing = document.getElementById('mixed-art-' + variant)
    if (existing) {
      existing.innerHTML = art
      return
    }
    const gleam = 'shield-gleam-' + variant
    // The mixed shield is drawn in official coordinates before the layout scales it.
    group.innerHTML = `<defs><g id="mixed-art-${variant}">${art}</g>
      <mask id="mixed-mask-${variant}" style="mask-type:alpha"><use href="#mixed-art-${variant}"/></mask>
      <linearGradient id="${gleam}" href="#original-shield-gleam"/>
      <linearGradient id="bolt-gleam-${variant}" href="#original-gleam"/></defs>
      <use href="#mixed-art-${variant}"/><g mask="url(#mixed-mask-${variant})">
        <rect width="20" height="36" mask="url(#shield-surface-official)" fill="url(#${gleam})"/>
        <rect width="20" height="36" mask="url(#pale-ink-official)" fill="url(#bolt-gleam-${variant})"/>
      </g><use href="#rim-shield-marks${suffix}" mask="url(#shield-surface-official)"/>`
  }
  const shapeSections = Object.fromEntries(
    previewParts.map(part => [
      part,
      ['size-taper', 'gap-fill', 'particles'].map(name =>
        document.querySelector(`details[data-panel="${part}-${name}"]`),
      ),
    ]),
  )
  function syncShapeControls() {
    for (const part of previewParts) {
      const disabled = !canBrushPart(settings, part)
      originals[part].disabled = disabled
      particlePanels[part].disabled = disabled
      const controls = part === 'shield' ? shieldControls : wordControls
      controls.querySelector(`[data-part="${part}"]`).disabled = disabled
      for (const section of shapeSections[part]) {
        syncPanelAvailability(
          section,
          disabled,
          editingGaps && section.dataset.panel === part + '-particles',
        )
      }
    }
    shieldControls.querySelector('[data-part="bolt"]').disabled = !canBrushPart(
      settings,
      'bolt',
    )
    syncUnderlays()
  }
  function addSlider(
    section,
    part,
    key,
    name,
    repaint,
    fraction = false,
    range,
  ) {
    const id =
      (fraction ? 'particles-' : '') +
      part +
      '-' +
      (key === 'edgeTaper' ? 'taper' : key)
    const current = fraction ? settings.particles[part] : settings[part]
    const read = design =>
      (fraction ? design.particles[part] : design[part])[key] ?? range?.default
    const label = document.createElement('label')
    label.htmlFor = id
    label.innerHTML = `<span>${name}</span><output id="${id}-output" for="${id}"></output><input type="range" id="${id}">`
    section.append(label)
    const input = label.querySelector('input')
    const output = label.querySelector('output')
    const title =
      section.dataset.label ?? section.querySelector('legend')?.textContent
    input.setAttribute(
      'aria-label',
      title ? title + ' ' + name.toLowerCase() : name,
    )
    const limits = key === 'size' ? dotSizeRange : range
    input.min = limits?.min ?? 0
    input.max = limits?.max ?? (fraction ? 1 : 100)
    input.step = range?.step ?? (fraction ? 0.01 : 1)
    input.defaultValue = read(saved)
    input.value = read(settings)
    function showValue() {
      showSliderValue(
        input,
        output,
        fraction ? Math.round(input.valueAsNumber * 100) + '%' : undefined,
      )
    }
    showValue()
    const update = (live = true) => {
      if (live && input.disabled) {
        input.value = read(settings)
        return
      }
      const value = input.valueAsNumber
      if (range && value === range.default) {
        delete current[key]
      } else {
        current[key] = value
      }
      if (key === 'speed') {
        updateParticleSpeed(part, value)
      }
      showValue()
      if (!live) {
        return
      }
      repaint?.()
      updateReset()
      if (fraction) {
        pendingDesign = true
      } else {
        persistDesign()
      }
    }
    inputHandlers.set(input, {
      family: brushFamily(part),
      update,
      read,
      showValue,
    })
    if (fraction) {
      changeHandlers.set(input, persistDesign)
    }
  }
  function updateVectorWord(size, taper) {
    if (wordStyle.value === 'dotted') {
      vectorWord.replaceChildren()
      return
    }
    if (wordStyle.value === 'solid') {
      vectorWord.innerHTML = renderSolidLetters(true)
      return
    }
    const changed = wordGeometry?.size !== size || wordGeometry.taper !== taper
    if (changed) {
      wordGeometry = {
        size,
        taper,
        dots: fitWordRimParticles(fields.word, size, taper),
        art: renderWordRim(fields.word, size, [], true),
      }
    }
    if (changed || !vectorWord.querySelector('mask')) {
      vectorWord.innerHTML = wordGeometry.art
    }
  }
  for (const part of ['shield', 'word', 'bolt']) {
    const section = document.createElement('fieldset')
    const title = {
      word: 'Letters',
      bolt: 'Lightning bolt',
      shield: 'Shield',
    }[part]
    section.dataset.label = title
    section.dataset.part = part
    if (part === 'bolt') {
      section.innerHTML = '<legend>' + title + '</legend>'
    } else {
      section.setAttribute('aria-label', title)
    }
    const controls = part === 'word' ? wordControls : shieldControls
    controls.append(section)
    const grids = new Map()
    function repaint(updateMotion = true) {
      const { edgeTaper, gapFill, size, taper } = settings[part]
      if (part === 'word') {
        updateVectorWord(size, taper)
        if (wordStyle.value === 'solid') {
          gleamGroups.delete(document.getElementById('word-circles'))
          gleamGroups.delete(document.getElementById('placed-word'))
          if (updateMotion && painters.shield) {
            syncParticles()
          }
          return
        }
      }
      for (const variant of part === 'word'
        ? ['official']
        : ['official', 'larger']) {
        let grid = grids.get(variant)
        if (!grid || grid.size !== size) {
          grid = {
            ...fitDots(fields[part], part, size, variant, fields.bolt),
            size,
          }
          grids.set(variant, grid)
        }
        const suffix = variant === 'larger' ? '-larger' : ''
        const group = document.getElementById(part + '-circles' + suffix)
        const ink = []
        group.innerHTML = renderDots(
          part,
          grid,
          taper,
          gapFill,
          settings[part].brush,
          ink,
          edgeTaper,
        )
        if (part === 'shield') {
          updateVectorShield(variant, grid.radius)
        }
        const gaps = ink.slice(grid.dots.length)
        gapInk.set(part + suffix, gaps)
        if (part === 'word' && wordStyle.value === 'rim') {
          baseInk.set(part, wordGeometry.dots.concat(gaps))
        } else {
          baseInk.set(part + suffix, ink)
        }
        if (part === 'shield') {
          document.getElementById('rim-shield-marks' + suffix).innerHTML =
            shieldStyle.value === 'rim'
              ? gaps
                  .map(dot => fitRestingParticle(fields.shield, dot))
                  .map(({ radius, x, y }) =>
                    dotSvg(part, x, y, radius, '#b475f0'),
                  )
                  .join('') + `<use href="#placed-shield${suffix}"/>`
              : ''
        }
        repaintMarks(part, suffix)
        indexDots(
          group,
          layouts[variant].scale,
          part === 'word' ? 'word' : 'shield',
        )
      }
      if (
        updateMotion &&
        (part === 'shield' || (part === 'word' && painters.shield))
      ) {
        syncParticles()
      }
    }
    addSlider(section, part, 'size', 'Dot size', repaint)
    addSlider(
      section,
      part,
      part === 'shield' ? 'edgeTaper' : 'taper',
      'Edge taper',
      repaint,
    )
    brushGrids[part] = () =>
      grids.get(
        part !== 'word' && layouts[settings.layout].scale !== 1
          ? 'larger'
          : 'official',
      )
    painters[part] = repaint
    // Build every part before syncing particles from saved preview settings.
    repaint(false)
  }
  for (const [part, panel] of Object.entries(particlePanels)) {
    const updatePaths = () => {
      dirtyPaths.add(part)
    }
    addSlider(
      panel,
      part,
      'speed',
      'Speed',
      undefined,
      true,
      particleSpeedRange,
    )
    addSlider(panel, part, 'agitation', 'Agitation', updatePaths, true)
    addSlider(panel, part, 'gravity', 'Gravity', updatePaths, true)
  }
  syncShapeControls()
  syncParticles()
  updateReset()
  function refreshShieldStyle() {
    syncShapeControls()
    painters.shield()
    syncBrushTools()
    select(settings.layout)
    updateReset()
  }
  function clearShieldPreviewHash() {
    if (
      particlePreview(previewMode()) ||
      ['#dotted-rim', '#solid-shield'].includes(location.hash)
    ) {
      history.replaceState(null, '', location.pathname + location.search)
    }
  }
  function changeShieldStyle() {
    if (shieldStyle.value === 'dotted') {
      delete settings.shieldStyle
    } else {
      settings.shieldStyle = shieldStyle.value
    }
    clearShieldPreviewHash()
    refreshShieldStyle()
    persistDesign()
  }
  function changeWordStyle() {
    if (wordStyle.value === 'dotted') {
      delete settings.wordStyle
    } else {
      settings.wordStyle = wordStyle.value
    }
    syncShapeControls()
    painters.word(false)
    select(settings.layout)
    syncParticles()
    syncBrushTools()
    updateReset()
    persistDesign()
  }
  const outlineToggles = new Map()
  function applyOutline(part, enabled) {
    const key = part + 'Outline'
    if (enabled) {
      settings[key] = true
    } else {
      delete settings[key]
    }
    outlineToggles.get(part)(enabled)
  }
  function mountOutline(part) {
    const toggle = document.getElementById(part + '-outline-toggle')
    const panel = document.getElementById(part + '-outline-settings')
    const input = document.getElementById(part + '-outline-width')
    const output = document.getElementById(part + '-outline-width-value')
    const stroke = document.querySelector('#' + part + '-outline use')
    const alignments = document.getElementById(
      part + '-outline-alignment',
    ).elements
    const alignmentKey = part + 'OutlineAlignment'
    const color = document.getElementById(part + '-outline-color')
    const picker = document.getElementById(part + '-outline-color-picker')
    const swatch = document.getElementById(part + '-outline-color-swatch')
    const currentColor = document.getElementById(
      part + '-outline-color-current',
    )
    const defaultColor = document.getElementById(
      part + '-outline-color-default',
    )
    const colorKey = part + 'OutlineColor'
    const widthKey = part + 'OutlineWidth'
    const read = design => design[widthKey] ?? logoOutlineWidth.default
    input.min = logoOutlineWidth.min
    input.max = logoOutlineWidth.max
    input.step = logoOutlineWidth.step
    input.defaultValue = read(saved)
    input.value = read(settings)
    function showWidth() {
      showPixelValue(input, output, partLength(part, input.valueAsNumber))
    }
    updateLengths.push(showWidth)
    function updateOutlineGeometry() {
      const geometry = logoOutlineGeometry(
        part,
        input.valueAsNumber,
        settings[alignmentKey],
      )
      stroke.setAttribute('stroke-width', geometry.width)
      if (geometry.mask) {
        stroke.setAttribute('mask', geometry.mask)
      } else {
        stroke.removeAttribute('mask')
      }
    }
    function update(live = true) {
      const width = input.valueAsNumber
      if (width === logoOutlineWidth.default) {
        delete settings[widthKey]
      } else {
        settings[widthKey] = width
      }
      updateOutlineGeometry()
      showWidth()
      if (live) {
        pendingDesign = true
        updateReset()
      }
    }
    outlineToggles.set(part, enabled => {
      toggle.checked = enabled
      panel.inert = !enabled
      if (!enabled && picker.matches(':popover-open')) {
        picker.hidePopover()
      }
      input.disabled = !enabled
      for (const choice of alignments) {
        choice.checked = choice.value === (settings[alignmentKey] ?? 'center')
      }
      guides[part].disabled = enabled
      syncGuide(part)
      document.body.classList.toggle('show-' + part + '-outline', enabled)
    })
    const readColor = design => design[colorKey] ?? logoOutlinePurple
    function updateColor(live = true) {
      if (live) {
        const normalized = normalizeOutlineColor(color.value)
        if (!normalized) {
          return
        }
        settings[colorKey] = normalized
        pendingDesign = true
        updateReset()
      }
      if (live) {
        unicodeBlockFallback.refresh()
      }
      syncWheel(readColor(settings))
      const useDefault = settings[colorKey] === undefined
      for (const chip of [swatch, currentColor]) {
        chip.toggleAttribute('data-gradient', useDefault)
        chip.style.setProperty('--outline-swatch', readColor(settings))
      }
      defaultColor.setAttribute('aria-pressed', String(useDefault))
      stroke.setAttribute('stroke', logoOutlineStroke(part, settings[colorKey]))
    }
    color.defaultValue = readColor(saved)
    color.value = readColor(settings)
    inputHandlers.set(color, {
      family: part,
      update: updateColor,
      read: readColor,
    })
    changeHandlers.set(color, () => {
      color.value = readColor(settings)
      persistDesign()
    })
    color.addEventListener('keydown', event => {
      if (event.key === 'Enter' && normalizeOutlineColor(color.value)) {
        event.preventDefault()
        color.value = readColor(settings)
        persistDesign()
        picker.hidePopover()
      }
    })
    const syncWheel = mountColorWheel(picker, (hex, commit = true) => {
      if (panel.inert) {
        return
      }
      color.value = hex
      updateColor()
      if (commit) {
        persistDesign()
      }
    })
    defaultColor.addEventListener('click', () => {
      delete settings[colorKey]
      color.value = logoOutlinePurple
      updateColor(false)
      updateReset()
      persistDesign()
      picker.hidePopover()
    })
    inputHandlers.set(input, { family: part, update, read })
    changeHandlers.set(input, persistDesign)
    for (const choice of alignments) {
      changeHandlers.set(choice, () => {
        if (choice.value === 'center') {
          delete settings[alignmentKey]
        } else {
          settings[alignmentKey] = choice.value
        }
        updateOutlineGeometry()
        updateReset()
        persistDesign()
      })
    }
    changeHandlers.set(toggle, () => {
      applyOutline(part, toggle.checked)
      updateReset()
      persistDesign()
    })
    update(false)
    updateColor(false)
    applyOutline(part, settings[part + 'Outline'] === true)
  }
  for (const part of previewParts) {
    mountOutline(part)
  }
  changeHandlers.set(shieldStyle, changeShieldStyle)
  changeHandlers.set(wordStyle, changeWordStyle)
  const brush = mountBrushControls({
    partLength,
    drawing,
    settings,
    fields,
    isOriginal,
    painters,
    updateReset,
    persistDesign,
    brushSuffix,
    repaintMarks,
    occupiedDots,
    brushGrids,
    syncParticles,
    preferences,
    setEditorPreference,
    readEditorState,
    writeEditorState,
    changeOriginal,
    refreshGapGuides,
    onGapEditing(editing) {
      if (editingGaps !== editing) {
        editingGaps = editing
        motion = previewPlayback(clock.paused, editingGaps)
        syncShapeControls()
        // Only Gap Fill needs the resting artwork and its exact brush grid.
        syncParticles()
        updateGleam()
      }
    },
  })
  updateLengths.push(brush.updateBrushValues)
  const { flushStroke, historyByPart, persistBrushHistory, syncBrushTools } =
    brush
  function updatePlaybackControl() {
    playback.disabled = editingGaps
    playback.title = motion.title
    playback.querySelector('span').textContent = motion.label
    document.body.classList.toggle(
      'preview-paused',
      !playback.hidden && motion.paused,
    )
  }
  playback.addEventListener('click', () => {
    clock.toggle()
    // Store phase, not wall time. Gap Fill never changes a manual pause.
    const now = clock.read()
    const held = {
      particleElapsed: particleElapsed(now),
      gleam:
        sweepStarted === undefined
          ? 0
          : (now - sweepStarted) % previewTiming.cycleMs,
    }
    for (const [part, { offset, rate }] of Object.entries(particleTiming)) {
      held[part] =
        particleEpoch === undefined
          ? 0
          : particleMotionPhase(now - particleEpoch, rate, offset)
    }
    setEditorPreference('pausedFrame', clock.paused ? held : undefined)
    motion = previewPlayback(clock.paused, editingGaps)
    syncParticleControls()
    syncAnimationFrames()
    updateTiming()
  })
  function persistResets() {
    writeEditorState(resetHistoryKey, Object.fromEntries(pendingResets))
  }
  const tickResetCountdown = createCountdown(
    pendingResets,
    persistResets,
    updateReset,
  )
  function applyShapeSettings(family, design, history, effects) {
    const targets = familyParts[family]
    brush.endPendingClears(targets)
    for (const suffix of ['Style', 'OutlineColor', 'OutlineAlignment']) {
      const key = family + suffix
      if (design[key] === undefined) {
        delete settings[key]
      } else {
        settings[key] = design[key]
      }
    }
    restoreEffects(family, effects)
    applyOutline(family, design[family + 'Outline'] === true)
    const style = family === 'shield' ? shieldStyle : wordStyle
    style.value = settings[family + 'Style'] ?? 'dotted'
    if (family === 'shield') {
      clearShieldPreviewHash()
    }
    for (const part of targets) {
      brush.restoreBrushState(part, design[part])
      historyByPart[part] = Array.isArray(history?.[part]) ? history[part] : []
    }
    persistBrushHistory()
    for (const [input, handler] of inputHandlers) {
      if (handler.family !== family) {
        continue
      }
      input.value = handler.read(design)
      handler.update(false)
    }
    syncShapeControls()
    for (const part of targets) {
      painters[part](false)
    }
    select(settings.layout)
    syncParticles()
    syncBrushTools()
    updateGleam()
    persistDesign()
  }
  function resetShape(family) {
    const pending = pendingResets.get(family)
    if (pending) {
      pendingResets.delete(family)
      if (pending.expiresAt > Date.now()) {
        applyShapeSettings(
          family,
          pending.design,
          pending.history,
          pending.effects,
        )
      }
    } else {
      const history = Object.fromEntries(
        familyParts[family].map(part => [part, historyByPart[part]]),
      )
      pendingResets.set(
        family,
        structuredClone({
          design: settings,
          effects: effectValues(family),
          history,
          expiresAt: Date.now() + cancelWindowMs,
        }),
      )
      applyShapeSettings(family, saved)
    }
    persistResets()
    tickResetCountdown()
  }
  const storedResets = readEditorState(resetHistoryKey)
  for (const family of previewParts) {
    const pending = decodeResetHistory(storedResets?.[family])
    if (pending) {
      pendingResets.set(family, pending)
    }
    resets[family].addEventListener('click', () => resetShape(family))
  }
  tickResetCountdown()
  save.disabled = false
  const saveEndpoint = document.documentElement.dataset.saveEndpoint
  const saveStatus = document.getElementById('save-status')
  const command = document.getElementById('rebuild-command')
  const savedPathKey = editorDesignKeys.savedPath
  function showSavedPath(file) {
    const argument = /^[a-zA-Z0-9_./-]+$/.test(file)
      ? file
      : "'" + file.replaceAll("'", "'\\''") + "'"
    command.textContent = 'pnpm run snapshots:header-gleam --config ' + argument
  }
  function exportDesign() {
    const particles = {}
    for (const part of previewParts) {
      particles[part] = { ...settings.particles[part] }
      if (particleToggles[part].checked && !particlePanels[part].disabled) {
        particles[part].animate = true
      } else {
        delete particles[part].animate
      }
    }
    return { ...settings, particles, gleam: gleamRates() }
  }
  function updateTiming(redraw = true) {
    queueHeaderSync()
    const design = exportDesign()
    const timing = animationTiming(design, fields)
    const previous = previewTiming
    previewTiming = timing
    const { cycleMs, loopFrames, periods, sweep, sweepFrames } = timing
    // Both speed controls can change the pause. Keep the light where it
    // was, then wake it on the new schedule instead of the old timeout.
    if (
      started !== undefined &&
      gleamEnabled() &&
      (previous.cycleMs !== cycleMs ||
        previous.sweep.duration !== sweep.duration ||
        previous.sweep.handoff !== sweep.handoff)
    ) {
      const now = clock.read()
      const phase = (now - sweepStarted) % previous.cycleMs
      const mapped = retimeGleamPhase(phase, previous, timing)
      sweepStarted = now - mapped
      if (clock.paused) {
        setEditorPreference('pausedFrame', {
          ...preferences.pausedFrame,
          gleam: mapped,
        })
      }
      if (redraw) {
        stopGleam()
        if (!document.hidden) {
          tick()
        }
      }
    }
    document.getElementById('shield-time').textContent = seconds(
      design.gleam.shield && sweep.handoff,
    )
    document.getElementById('word-time').textContent = seconds(
      design.gleam.word && sweep.duration - sweep.handoff,
    )
    for (const part of previewParts) {
      document.getElementById(part + '-loop').textContent = seconds(
        periods[part],
      )
    }
    updateTraffic(timing, design.gleam)
    const animated = sweepFrames + loopFrames > 0
    // Keep Play reachable if the last effect is turned off during a manual pause.
    playback.hidden = !animated && !clock.paused
    updatePlaybackControl()
    document.getElementById('cycle-summary').textContent = animated
      ? `One sheet holds up to ${headerFps} FPS.` +
        (canCropSheet(periods)
          ? ' At lower rates, the CLI can load just the rows it needs.'
          : '')
      : 'Still image. Turn on Gleam or enable particle motion.'
    document.getElementById('playback-rates').hidden = !animated
    document.getElementById('sprite-counts').innerHTML = traffic.rates
      .map(({ fps }) => {
        const { loopFrames: loop, sweepFrames: opening } = animationTiming(
          design,
          fields,
          fps,
        )
        return `<tr><th scope="row">${fps} FPS</th><td>${opening || '—'}</td><td>${loop || '—'}</td><td>${opening + loop}</td></tr>`
      })
      .join('')
  }
  let saveFeedbackTimer
  function clearSaveFeedback() {
    save.removeAttribute('data-saved')
    saveStatus.textContent = ''
  }
  document.getElementById('reset-design').addEventListener('click', () => {
    if (!window.confirm('Reset the logo design to its defaults?')) {
      return
    }
    flushStroke()
    pendingResets.clear()
    brush.endPendingClears(parts)
    pendingDesign = false
    resetEditorDesign(
      preferences,
      () => localStorage,
      () => sessionStorage,
    )
    history.replaceState(null, '', location.pathname + location.search)
    location.reload()
  })
  save.addEventListener('click', async () => {
    clearTimeout(saveFeedbackTimer)
    clearSaveFeedback()
    const design = exportDesign()
    if (saveEndpoint) {
      save.disabled = true
      try {
        const result = await fetch(saveEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(design),
        })
        if (!result.ok) {
          throw new Error('Save failed')
        }
        const { file } = await result.json()
        showSavedPath(file)
        try {
          localStorage.setItem(savedPathKey, file)
        } catch {
          /* Storage is optional. */
        }
        save.setAttribute('data-saved', '')
        saveStatus.textContent = 'Design saved.'
        saveFeedbackTimer = setTimeout(clearSaveFeedback, feedbackMs)
      } catch {
        saveStatus.textContent = 'Couldn’t save the design. Try again.'
      } finally {
        save.disabled = false
      }
      return
    }
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(design, null, 2) + '\n'], {
        type: 'application/json',
      }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'design.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
  if (saveEndpoint) {
    try {
      const lastFile = localStorage.getItem(savedPathKey)
      if (lastFile) {
        showSavedPath(lastFile)
      }
    } catch {
      /* Storage is optional. */
    }
  }
  select(settings.layout)
  syncBrushTools()
  function applyMotionPreview() {
    setHeaderMode(linkedMode() ?? savedMode())
    const mode = previewMode()
    applyParticleChoices()
    const animateGleam =
      !reducedMotion.matches &&
      (mode === 'particles-gleam' || mode === 'original-gleam-preview')
    for (const part of previewParts) {
      originals[part].checked = readPartChoice(
        'original',
        part,
        mode === 'original-gleam-preview',
      )
      gleams[part].checked = readPartChoice(
        'gleam',
        part,
        settings.gleam === undefined
          ? animateGleam
          : settings.gleam[part] !== undefined,
      )
    }
    syncOriginal()
    if (particlePreview(mode) && !reducedMotion.matches) {
      settings.shieldStyle = shieldStyle.value = 'rim'
      refreshShieldStyle()
    }
    updateGleam()
    updateReset()
    if (mode === 'traffic') {
      const trafficPanel = document.getElementById('traffic')
      trafficPanel.closest('.logo-details').open = true
      trafficPanel.open = true
      trafficPanel.scrollIntoView()
    }
  }
  if (clock.paused) {
    sweepStarted = -pausedFrame.gleam
    for (const part of previewParts) {
      const phase = pausedFrame[part]
      if (Number.isFinite(phase) && phase >= 0 && phase < 1) {
        particleTiming[part].offset = phase * gleamInterval
      }
    }
  }
  applyMotionPreview()
  // Paint restored panel settings before enabling transitions for interactions.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => document.body.classList.add('editor-ready'))
  })
  window.addEventListener('hashchange', applyMotionPreview)
  window.addEventListener('pagehide', () => {
    flushStroke()
    if (pendingDesign) {
      persistDesign()
    }
  })
  if (location.hash === '#gap-brush' && canBrushPart(settings, 'shield')) {
    const gapBrush = document.getElementById('gap-brush')
    openRail(gapBrush.closest('.shape-rail'))
    gapBrush.open = true
    document.querySelector('details[data-panel="guides"]').open = true
    gapBrush.scrollIntoView()
  }
  brush.syncGapEditing()
  return {
    setEditorPreference,
    restoreDesign,
    shape,
    setWidth,
    guide,
    num,
    label,
    select,
    persistDesign,
    indexDots,
    moveGleam,
    paintGleam,
    tick,
    applyParticleChoices,
    addParticleLayer,
    paintDenseParticles,
    advanceParticles,
    syncParticles,
    updateGleam,
    syncOriginal,
    changeOriginal,
    brushSuffix,
    occupiedDots,
    placedDots,
    repaintMarks,
    hasShapeChanges,
    updateReset,
    updateVectorShield,
    syncShapeControls,
    applyOutline,
    addSlider,
    updateVectorWord,
    refreshShieldStyle,
    clearShieldPreviewHash,
    changeShieldStyle,
    changeWordStyle,
    resetShape,
    persistResets,
    tickResetCountdown,
    applyShapeSettings,
    showSavedPath,
    applyMotionPreview,
    brush,
    changeHandlers,
    inputHandlers,
    painters,
    previewMode,
    previewPreference,
  }
}

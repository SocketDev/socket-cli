/* eslint-disable n/no-unsupported-features/node-builtins -- The editor uses browser local storage. */
// Bundled into the standalone editor alongside its shared SVG renderer.
/* global window document DOMPoint MutationObserver requestAnimationFrame cancelAnimationFrame */
import { brushCell, brushSegment, readBrush, writeBrush } from './brush.mts'
import {
  brushGapPlan,
  canPlaceDot,
  density,
  paintRadius,
  parts,
} from './design.mts'
import {
  cancelWindowMs,
  countdownSeconds,
  createCountdown,
  editorDesignKeys,
  readPendingAction,
} from './editor-state.mts'
import { showPixelValue, showSliderValue } from './editor-values.mjs'

export function canBrushPart(settings, part) {
  if (part === 'bolt') {
    return !settings.shieldStyle || settings.shieldStyle === 'dotted'
  }
  return settings[part + 'Style'] !== 'solid'
}

export const brushFamily = part => (part === 'word' ? 'word' : 'shield')

export const gapPointKey = ({ x, y }) => `${x},${y}`

function gapCircle(x, y, radius) {
  const r = radius.toFixed(3)
  const width = (2 * radius).toFixed(3)
  return `M${(x - radius).toFixed(3)} ${y.toFixed(3)}a${r} ${r} 0 1 0 ${width} 0a${r} ${r} 0 1 0 -${width} 0Z`
}

export function renderGapGuide(grid, taper, percent, filled, placed) {
  const { blocked, radius, sites } = brushGapPlan(grid, taper, percent)
  const filledSites = new Set(filled.map(gapPointKey))
  const open = []
  const small = []
  if (radius) {
    for (const site of sites) {
      const { x, y } = site
      if (
        filledSites.has(gapPointKey(site)) ||
        placed.some(
          dot => (x - dot.x) ** 2 + (y - dot.y) ** 2 < dot.radius ** 2,
        )
      ) {
        continue
      }
      if (blocked.has(brushCell(x, y))) {
        small.push(
          `M${(x - 0.3).toFixed(3)} ${(y - 0.3).toFixed(3)}l.6 .6m0-.6-.6 .6`,
        )
      } else {
        open.push(gapCircle(x, y, radius))
      }
    }
  }
  const painted = filled
    .concat(placed)
    .map(dot => gapCircle(dot.x, dot.y, dot.radius))
  // Batch by state so moving Fill size only replaces a few SVG paths.
  return [
    ['edge', small],
    ['small', small],
    ['open', open],
    ['filled', painted],
  ]
    .map(
      ([kind, paths]) =>
        `<path class="gap-indicator gap-${kind}" data-count="${paths.length}" d="${paths.join('')}"/>`,
    )
    .join('')
}

export function showGapOverlay({ legend, showGaps }, visible) {
  showGaps.setAttribute('aria-pressed', String(visible))
  legend.hidden = !visible
}

export function mountBrushControls({
  brushGrids,
  brushSuffix,
  changeOriginal,
  drawing,
  fields,
  isOriginal,
  occupiedDots,
  onGapEditing,
  painters,
  partLength,
  persistDesign,
  preferences,
  readEditorState,
  refreshGapGuides,
  repaintMarks,
  setEditorPreference,
  settings,
  syncParticles,
  updateReset,
  writeEditorState,
}) {
  let activePart = parts.includes(preferences.brushPart)
    ? preferences.brushPart
    : 'shield'
  let shieldPart = activePart === 'bolt' ? 'bolt' : 'shield'
  function brushPart(family) {
    if (family === 'word') {
      return 'word'
    }
    return canBrushPart(settings, shieldPart) ? shieldPart : 'shield'
  }
  function activatePart(part) {
    if (part !== 'word') {
      shieldPart = part
    }
    if (activePart !== part) {
      activePart = part
      setEditorPreference('brushPart', part)
    }
  }

  const template = document.getElementById('brush-controls')
  const panels = Array.from(
    document.querySelectorAll('[data-brush-panel]'),
    panel => {
      panel.append(template.content.cloneNode(true))
      const control = name => panel.querySelector('[data-brush="' + name + '"]')
      function slider(name, output, suffix) {
        const input = control(name)
        input.id = panel.dataset.brushPanel + suffix
        input.closest('label').htmlFor = input.id
        control(output).setAttribute('for', input.id)
        return input
      }
      return {
        panel,
        family: panel.dataset.brushPanel,
        size: slider('size', 'diameter', '-brush-size'),
        diameter: control('diameter'),
        fill: slider('fill', 'value', '-fill-size'),
        value: control('value'),
        cursor: control('cursor'),
        paint: control('paint'),
        erase: control('erase'),
        undo: control('undo'),
        clear: control('clear'),
        showGaps: control('show-gaps'),
        legend: panel.querySelector('.gap-legend'),
      }
    },
  )
  let brushRadius = Number.isFinite(preferences.brushSize)
    ? preferences.brushSize
    : 2
  let fillPercent = Number.isFinite(preferences.fillSize)
    ? preferences.fillSize
    : 100
  if (!Number.isFinite(preferences.fillSize)) {
    try {
      const previous = window.localStorage.getItem(editorDesignKeys.fillSize)
      if (previous !== null && Number.isFinite(Number(previous))) {
        fillPercent = Number(previous)
      }
    } catch {
      /* Storage is optional. */
    }
  }
  function updateBrushValues() {
    for (const { diameter, family, fill, size, value } of panels) {
      size.value = brushRadius
      showPixelValue(size, diameter, partLength(family, 2 * size.valueAsNumber))
      fill.value = fillPercent
      showSliderValue(fill, value)
    }
  }
  updateBrushValues()
  const [first] = panels
  brushRadius = first.size.valueAsNumber
  fillPercent = first.fill.valueAsNumber
  for (const { fill, panel, size } of panels) {
    panel.addEventListener('input', ({ target }) => {
      if (target === size) {
        brushRadius = size.valueAsNumber
        setEditorPreference('brushSize', brushRadius)
      } else if (target === fill) {
        fillPercent = fill.valueAsNumber
        setEditorPreference('fillSize', fillPercent)
        refreshGapGuides()
      }
      updateBrushValues()
      const cursor = drawing.querySelector('.brush-ring')
      if (cursor) {
        sizeCursor(cursor, cursor.dataset.part)
      }
    })
  }
  for (const view of panels) {
    showGapOverlay(view, preferences['show-gaps-' + view.family] === true)
  }
  const historyKey = editorDesignKeys.brushHistory
  const storedHistory = readEditorState(historyKey)
  const historyByPart = Object.fromEntries(
    parts.map(part => [
      part,
      Array.isArray(storedHistory?.[part])
        ? storedHistory[part].slice(-30)
        : [],
    ]),
  )
  function persistBrushHistory() {
    writeEditorState(historyKey, historyByPart)
  }
  const clearKey = editorDesignKeys.brushClear
  const storedClears = readEditorState(clearKey)
  const pendingClears = new Map()
  for (const part of parts) {
    const pending = readPendingAction(storedClears?.[part])
    if (pending?.marks && Array.isArray(pending.history)) {
      pendingClears.set(part, pending)
    }
  }
  function persistPendingClears() {
    writeEditorState(clearKey, Object.fromEntries(pendingClears))
  }
  const tickClearCountdown = createCountdown(
    pendingClears,
    persistPendingClears,
    syncBrushTools,
  )
  function endPendingClears(targets) {
    const before = pendingClears.size
    for (const part of targets) {
      pendingClears.delete(part)
    }
    if (before !== pendingClears.size) {
      persistPendingClears()
      tickClearCountdown()
    }
  }
  let painting = preferences.brushMode === 'paint'
  let armed =
    (painting || preferences.brushMode === 'erase') &&
    canBrushPart(settings, activePart) &&
    !isOriginal(activePart)
  let stroke = null
  let frame = 0
  function syncBrushTools() {
    drawing.classList.toggle('brushing', armed)
    for (const view of panels) {
      const part = brushPart(view.family)
      const brushing = armed && brushFamily(activePart) === view.family
      const erasing = brushing && !painting
      view.fill.disabled = erasing
      view.cursor.setAttribute('aria-pressed', String(!brushing))
      view.paint.setAttribute('aria-pressed', String(brushing && painting))
      view.erase.setAttribute('aria-pressed', String(erasing))
      const editable = !isOriginal(part) && canBrushPart(settings, part)
      view.undo.disabled = !editable || !historyByPart[part].length
      const pending = pendingClears.get(part)
      const seconds = pending
        ? countdownSeconds(pending.expiresAt, Date.now())
        : 0
      view.clear.textContent = seconds ? `Cancel (${seconds}s)` : 'Clear'
      if (seconds) {
        view.clear.setAttribute('aria-label', 'Cancel clear')
        view.clear.title = 'Restore the cleared brush marks'
      } else {
        view.clear.removeAttribute('aria-label')
        view.clear.title = 'Clear this shape’s brush marks and undo history'
      }
      view.clear.disabled =
        !editable ||
        (!seconds &&
          settings[part].brush === undefined &&
          !settings[part].placed?.length)
    }
  }
  function refreshBrush(part) {
    painters[part]()
    updateReset()
    persistDesign()
    syncBrushTools()
  }
  function selectTool(mode, part = activePart) {
    armed = mode !== 'cursor'
    painting = mode === 'paint'
    activatePart(part)
    setEditorPreference('brushMode', mode)
    if (armed) {
      document.querySelector('details[data-panel="guides"]').open = true
      if (isOriginal(part)) {
        changeOriginal(part, false)
      }
    }
    drawing.querySelector('.brush-ring')?.remove()
    syncBrushTools()
  }
  function syncGapEditing() {
    let editing = false
    for (const { family, panel } of panels) {
      if (
        panel.matches(
          '.shape-rail[data-open] details[open] > [data-brush-panel]',
        )
      ) {
        editing = true
      } else if (armed && brushFamily(activePart) === family) {
        flushStroke()
        stroke = null
        selectTool('cursor')
      }
    }
    onGapEditing(editing)
  }
  // Watch both levels so a collapsed rail can't leave an invisible tool active.
  const observer = new MutationObserver(syncGapEditing)
  for (const { panel } of panels) {
    observer.observe(panel.closest('details'), { attributeFilter: ['open'] })
    observer.observe(panel.closest('.shape-rail'), {
      attributeFilter: ['data-open'],
    })
  }
  function brushState(part) {
    return { brush: settings[part].brush, placed: settings[part].placed }
  }
  function remember(part, state = brushState(part)) {
    historyByPart[part].push(state)
    if (historyByPart[part].length > 30) {
      historyByPart[part].shift()
    }
  }
  function restoreBrushState(part, previous) {
    if (previous.brush === undefined) {
      delete settings[part].brush
    } else {
      settings[part].brush = previous.brush
    }
    if (previous.placed) {
      settings[part].placed = previous.placed
    } else {
      delete settings[part].placed
    }
  }
  function undoBrush(part = activePart) {
    const previous = historyByPart[part].pop()
    if (!previous) {
      return
    }
    restoreBrushState(part, previous)
    refreshBrush(part)
    persistBrushHistory()
  }
  function clearBrush(part = activePart) {
    const previous = pendingClears.get(part)
    if (previous) {
      pendingClears.delete(part)
      if (previous.expiresAt > Date.now()) {
        restoreBrushState(part, previous.marks)
        historyByPart[part] = previous.history
      }
    } else {
      pendingClears.set(part, {
        expiresAt: Date.now() + cancelWindowMs,
        history: historyByPart[part],
        marks: brushState(part),
      })
      historyByPart[part] = []
      restoreBrushState(part, {})
    }
    persistPendingClears()
    refreshBrush(part)
    persistBrushHistory()
    tickClearCountdown()
  }
  const brushActions = new Map([
    ['cursor', part => selectTool('cursor', part)],
    ['paint', part => selectTool('paint', part)],
    ['erase', part => selectTool('erase', part)],
    ['undo', undoBrush],
    ['clear', clearBrush],
  ])
  for (const view of panels) {
    const { family, panel } = view
    panel.addEventListener('click', event => {
      const action = event.target.closest('button')?.dataset.brush
      if (action === 'show-gaps') {
        const key = 'show-gaps-' + family
        const visible = preferences[key] !== true
        setEditorPreference(key, visible)
        showGapOverlay(view, visible)
        if (visible) {
          document.querySelector('details[data-panel="guides"]').open = true
        }
        refreshGapGuides()
      } else {
        brushActions.get(action)?.(brushPart(family))
      }
    })
  }
  function localPoint(event, part) {
    const instance =
      drawing.querySelectorAll('.dot-art > use')[part === 'word' ? 1 : 0]
    const position = new DOMPoint(event.clientX, event.clientY).matrixTransform(
      instance.getScreenCTM().inverse(),
    )
    return { instance, position }
  }
  function hitPart(event) {
    // A hand-painted dot may cross the original bolt outline.
    for (const name of ['bolt', 'shield']) {
      if (
        isOriginal(name) ||
        !canBrushPart(settings, name) ||
        !settings[name].placed?.length
      ) {
        continue
      }
      const { position } = localPoint(event, name)
      const group = document.getElementById(
        'placed-' + name + brushSuffix(name),
      )
      for (const dot of group.children) {
        if (
          Math.hypot(
            dot.cx.baseVal.value - position.x,
            dot.cy.baseVal.value - position.y,
          ) <= dot.r.baseVal.value
        ) {
          return name
        }
      }
    }
    // The bolt is drawn on top of the shield. Test the same source shapes in
    // that order so the spaces between white dots still select the bolt.
    for (const part of ['bolt', 'shield', 'word']) {
      if (isOriginal(part) || !canBrushPart(settings, part)) {
        continue
      }
      const { position } = localPoint(event, part)
      const field = fields[part]
      const col = Math.floor((position.x - field.x) * density)
      const row = Math.floor((position.y - field.y) * density)
      if (
        col >= 0 &&
        row >= 0 &&
        col < field.width &&
        row < field.height &&
        field.data[row * field.width + col]
      ) {
        return part
      }
    }
    return null
  }
  function sizeCursor(cursor, part) {
    cursor.firstElementChild.setAttribute('r', brushRadius)
    cursor.lastElementChild.setAttribute(
      'r',
      painting ? paintRadius(brushGrids[part]().radius, fillPercent) : 0,
    )
  }
  function brushPoint(event, part) {
    const { instance, position: point } = localPoint(event, part)
    let cursor = drawing.querySelector('.brush-ring')
    if (!cursor) {
      cursor = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      cursor.setAttribute('class', 'brush-ring')
      cursor.innerHTML =
        '<circle vector-effect="non-scaling-stroke"/><circle class="brush-sample"/>'
      drawing.append(cursor)
    }
    cursor.setAttribute(
      'transform',
      instance.getAttribute('transform') +
        ' translate(' +
        point.x +
        ' ' +
        point.y +
        ')',
    )
    cursor.dataset.part = part
    sizeCursor(cursor, part)
    cursor.lastElementChild.style.fill =
      part === 'bolt' ? '#fff' : part === 'shield' ? '#ba50ef' : '#f7f3ef'
    return point
  }
  function placeStrokeDots() {
    const { fill, part, path } = stroke
    const field = fields[part === 'word' ? 'word' : 'shield']
    const ink = occupiedDots(part, brushSuffix(part), true)
    const existing = settings[part].placed ?? []
    let marks = [...existing]
    const radius = paintRadius(brushGrids[part]().radius, fill)
    for (const point of path) {
      if (!fill) {
        marks = marks.filter(
          dot => Math.hypot(dot.x - point.x, dot.y - point.y) > brushRadius,
        )
        continue
      }
      const dot = {
        x: Number(point.x.toFixed(3)),
        y: Number(point.y.toFixed(3)),
        radius,
      }
      if (canPlaceDot(dot, field, ink)) {
        ink.push(dot)
        marks.push(dot)
      }
    }
    path.length = 0
    if (marks.length === existing.length) {
      return false
    }
    if (marks.length) {
      settings[part].placed = marks
    } else {
      delete settings[part].placed
    }
    return true
  }
  function flushStroke() {
    if (frame) {
      cancelAnimationFrame(frame)
    }
    frame = 0
    if (stroke?.dirty) {
      stroke.dirty = false
      const part = stroke.part
      if (stroke.maskChanged) {
        settings[part].brush = writeBrush(stroke.mask)
        painters[part]()
      }
      // A stroke can place a dot even when its brush mask stays the same.
      const placed = placeStrokeDots()
      if (!stroke.maskChanged && !placed) {
        return
      }
      stroke.maskChanged = false
      const firstChange = !stroke.changed
      if (firstChange) {
        if (pendingClears.delete(part)) {
          persistPendingClears()
        }
        remember(part, stroke.before)
        stroke.changed = true
      }
      if (placed) {
        repaintMarks(part, '')
        if (part !== 'word') {
          repaintMarks(part, '-larger')
        }
        syncParticles()
      }
      updateReset()
      persistDesign()
      if (firstChange) {
        persistBrushHistory()
      }
      syncBrushTools()
    }
  }
  function applyBrush(point) {
    const { last, mask, part } = stroke
    const r = brushRadius
    const field = fields[part]
    // Ignore the guides and surrounding page when starting a stroke.
    if (
      !last &&
      (point.x < field.x - r ||
        point.y < field.y - r ||
        point.x > field.x + field.width / density + r ||
        point.y > field.y + field.height / density + r)
    ) {
      return
    }
    stroke.last = point
    if (
      brushSegment(mask, last ?? point, point, r, stroke.fill, stroke.blocked)
    ) {
      stroke.maskChanged = true
    }
    const length = last ? Math.hypot(point.x - last.x, point.y - last.y) : 0
    const steps = Math.max(
      1,
      Math.ceil(
        length /
          Math.max(0.2, paintRadius(brushGrids[part]().radius, stroke.fill)),
      ),
    )
    for (let step = 1; step <= steps; step++) {
      stroke.path.push(
        !last
          ? point
          : {
              x: last.x + ((point.x - last.x) * step) / steps,
              y: last.y + ((point.y - last.y) * step) / steps,
            },
      )
    }
    stroke.dirty = true
    if (!frame) {
      frame = requestAnimationFrame(flushStroke)
    }
  }
  drawing.addEventListener('pointerdown', event => {
    if (event.button !== 0 || stroke) {
      return
    }
    if (armed) {
      event.preventDefault()
    }
    const part = hitPart(event)
    if (!part) {
      return
    }
    activatePart(part)
    syncBrushTools()
    if (!armed) {
      return
    }
    const mask = readBrush(settings[part].brush)
    stroke = {
      fill: painting ? fillPercent : 0,
      path: [],
      blocked: painting
        ? brushGapPlan(brushGrids[part](), settings[part].taper, fillPercent)
            .blocked
        : undefined,
      part,
      mask,
      id: event.pointerId,
      last: null,
      before: brushState(part),
      maskChanged: false,
      changed: false,
      dirty: false,
    }
    drawing.setPointerCapture(event.pointerId)
    applyBrush(brushPoint(event, part))
  })
  drawing.addEventListener('pointermove', event => {
    if (!armed || (stroke && event.pointerId !== stroke.id)) {
      return
    }
    const part = stroke?.part ?? hitPart(event)
    if (!part) {
      drawing.querySelector('.brush-ring')?.remove()
      return
    }
    const point = brushPoint(event, part)
    if (stroke) {
      applyBrush(point)
    }
  })
  drawing.addEventListener('pointerup', event => {
    if (stroke?.id === event.pointerId) {
      applyBrush(brushPoint(event, stroke.part))
    }
  })
  drawing.addEventListener('lostpointercapture', () => {
    flushStroke()
    stroke = null
  })
  drawing.addEventListener('pointerleave', () =>
    drawing.querySelector('.brush-ring')?.remove(),
  )
  tickClearCountdown()
  return {
    get fillPercent() {
      return fillPercent
    },
    updateBrushValues,
    endPendingClears,
    persistBrushHistory,
    syncBrushTools,
    syncGapEditing,
    refreshBrush,
    selectTool,
    brushState,
    remember,
    restoreBrushState,
    persistPendingClears,
    tickClearCountdown,
    undoBrush,
    clearBrush,
    localPoint,
    hitPart,
    brushPoint,
    placeStrokeDots,
    flushStroke,
    applyBrush,
    historyByPart,
  }
}

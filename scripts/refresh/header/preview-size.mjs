/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs in the browser. */
/* global document, window, matchMedia, ResizeObserver */
import { mountPreviewLogo } from './preview-logo.mjs'
import {
  headerLayout,
  helpResizeDelay,
  minHelpColumns,
} from '../../../src/utils/terminal/help/resize.mts'
import { reportLayout } from '../../../src/utils/terminal/report-layout.mts'

// Use the Help window as the starting size for every command mockup.
const defaultColumns = 132

const versionKey = 'socket-cli.preview.version'

function mountVersionToggle(view, setPaused) {
  const toggle = document.querySelector('#version-toggle')
  const number = toggle.querySelector('sup')
  const output = view.querySelector('.npm-output')
  const panel = view.querySelector('fieldset')
  let previousFocus
  function show(npm) {
    const focused = document.activeElement
    view.dataset.version = npm ? 'v1' : 'v2'
    number.textContent = npm ? '1' : '2'
    toggle.title = npm ? 'Switch to v2 (native)' : 'Switch to v1 (npm)'
    toggle.setAttribute('aria-label', toggle.title)
    setPaused(npm)
    view.dispatchEvent(new window.Event('versionchange'))
    if (output) {
      if (npm && panel.contains(focused)) {
        previousFocus = focused
      }
      output.hidden = !npm
      panel.hidden = npm
      // A change from another tab should leave toolbar and menu focus alone.
      if (
        focused === document.body ||
        panel.contains(focused) ||
        output.contains(focused)
      ) {
        const target = npm
          ? output
          : (previousFocus ??
            panel.querySelector(
              'details[open] > summary, [role="listbox"], .analytics-content',
            ))
        target?.focus({ preventScroll: true })
      }
    } else if (panel.contains(focused) && !focused.getClientRects().length) {
      panel
        .querySelector(
          'section:not([hidden]) :is([aria-checked="true"]:enabled, a[href], input)',
        )
        ?.focus()
    }
  }
  function restore() {
    let saved
    try {
      saved = window.localStorage.getItem(versionKey)
    } catch {
      // A standalone file may have no storage. Keep the current pick.
      saved = view.dataset.version
    }
    if (view.dataset.version !== (saved === 'v1' ? 'v1' : 'v2')) {
      show(saved === 'v1')
    }
  }
  restore()
  window.addEventListener('storage', event => {
    if (event.key === versionKey || event.key === null) {
      restore()
    }
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      restore()
    }
  })
  toggle.addEventListener('mousedown', event => event.preventDefault())
  toggle.addEventListener('click', () => {
    show(view.dataset.version !== 'v1')
    try {
      window.localStorage.setItem(versionKey, view.dataset.version)
    } catch {
      // The switch still works on this page.
    }
  })
}

export function mountCommandPreview(reopen, list, pageReset) {
  const view = document.querySelector('#view')
  const again = document.querySelector('#again')
  // Only add a tab stop when the text actually needs to scroll.
  const scrollFocus = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const overflow =
        target.scrollWidth > target.clientWidth ||
        target.scrollHeight > target.clientHeight
      target.tabIndex = overflow ? 0 : -1
    }
  })
  for (const region of view.querySelectorAll('.npm-header, #report-detail')) {
    scrollFocus.observe(region)
  }
  const { animateLogo, setPaused, stopLogo } = mountPreviewLogo(view)
  const { measure, refreshReset } = mountPreviewSize(
    view.dataset.report ?? 'help',
    animateLogo,
    list,
    pageReset,
  )
  function setOpen(open) {
    view.hidden = !open
    again.hidden = open
    if (open) {
      animateLogo()
    } else {
      stopLogo()
      again.focus()
    }
  }
  again.addEventListener('click', () => {
    setOpen(true)
    reopen()
  })
  mountVersionToggle(view, setPaused)
  return { view, measure, refreshReset, setOpen }
}

function mountPreviewSize(name, animateLogo, list, pageReset) {
  const minimum = name === 'help' ? minHelpColumns : 32
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  // The window stays centered, so moving either edge changes both sides.
  const stage = document.querySelector('.preview-stage')
  const terminal = document.querySelector('#console')
  const logo = terminal.querySelector('canvas.logo')
  const grips = document.querySelectorAll('.resize-grip')
  const sizeLabel = document.querySelector('#preview-dimensions')
  const resetSize = document.querySelector('#reset-size')
  if (pageReset) {
    resetSize.title = pageReset.label ?? 'Reset Mockup'
    resetSize.setAttribute('aria-label', resetSize.title)
  }
  const storageKeys = {
    columns: `socket-cli.${name}-preview.columns.v1`,
    rows: `socket-cli.${name}-preview.rows.v1`,
  }
  const preferred = { columns: null, rows: null }
  const measure = document.createElement('span')
  measure.style.cssText = 'position:absolute;width:1ch;visibility:hidden'
  // Measure the font that lays out the rows, including preview font overrides.
  const container = list ?? terminal
  container.append(measure)
  let drag = null
  try {
    for (const axis of Object.keys(storageKeys)) {
      const value = Number(window.localStorage.getItem(storageKeys[axis]))
      if (Number.isSafeInteger(value) && value > 0) {
        preferred[axis] = value
      }
    }
  } catch {
    /* Storage is optional. */
  }

  function limits(axis) {
    const body = window.getComputedStyle(document.body)
    const rows = axis === 'rows'
    const cell = rows
      ? parseFloat(window.getComputedStyle(terminal).lineHeight)
      : // A hidden Help list has no bounding box after quitting.
        parseFloat(window.getComputedStyle(measure).width)
    const available = rows
      ? window.innerHeight -
        parseFloat(body.paddingTop) -
        parseFloat(body.paddingBottom)
      : document.body.clientWidth -
        parseFloat(body.paddingLeft) -
        parseFloat(body.paddingRight)
    const max = Math.max(1, Math.floor(available / cell))
    const min = Math.min(rows ? 8 : minimum, max)
    const initial = rows ? max : Math.min(defaultColumns, max)
    return { cell, min, max, initial, available }
  }
  let resizeTimer
  let lastSize
  function refreshSize() {
    // Read both dimensions together before changing the grid.
    const bounds = { columns: limits('columns'), rows: limits('rows') }
    const sizes = {}
    for (const axis of ['columns', 'rows']) {
      const { available, cell, initial, max, min } = bounds[axis]
      const current = Math.max(min, Math.min(max, preferred[axis] ?? initial))
      // Fill the frame at full size. Snap smaller sizes to whole cells.
      const extent = current === max ? available : current * cell
      const dimension = axis === 'columns' ? 'width' : 'height'
      stage.style.setProperty(`--preview-${dimension}`, extent + 'px')
      sizes[axis] = { min, max, current }
    }
    const { height, width } = terminal.getBoundingClientRect()
    // Mirror terminal resize events. Pointer motion within a cell doesn't count.
    const size = sizes.columns.current + 'x' + sizes.rows.current
    if (lastSize && size !== lastSize) {
      terminal.setAttribute('data-resizing', '')
      sizeLabel.hidden = false
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        terminal.removeAttribute('data-resizing')
        sizeLabel.hidden = true
      }, helpResizeDelay)
    }
    const { padding, visible } = headerLayout(
      sizes.columns.current,
      sizes.rows.current,
    )
    terminal.style.setProperty('--header-padding', padding + 'lh')
    if (name !== 'help' && name !== 'analytics') {
      const { sideBySide } = reportLayout(sizes.columns.current)
      terminal.toggleAttribute('data-wide', sideBySide)
    }
    if (logo.hidden !== !visible) {
      logo.hidden = !visible
      animateLogo()
    }
    lastSize = size
    sizeLabel.textContent =
      Math.round(width) +
      ' × ' +
      Math.round(height) +
      ' px · ' +
      sizes.columns.current +
      ' cols × ' +
      sizes.rows.current +
      ' rows'
    for (const grip of grips) {
      const { current, max, min } =
        sizes[
          grip.getAttribute('aria-orientation') === 'horizontal'
            ? 'rows'
            : 'columns'
        ]
      grip.setAttribute('aria-valuemin', min)
      grip.setAttribute('aria-valuemax', max)
      grip.setAttribute('aria-valuenow', current)
      grip.setAttribute('aria-valuetext', sizeLabel.textContent)
    }
    refreshReset()
  }
  function refreshReset() {
    resetSize.disabled =
      preferred.columns === null &&
      preferred.rows === null &&
      !pageReset?.changed()
  }
  function persistSize() {
    try {
      for (const axis of Object.keys(storageKeys)) {
        if (preferred[axis] === null) {
          window.localStorage.removeItem(storageKeys[axis])
        } else {
          window.localStorage.setItem(
            storageKeys[axis],
            String(preferred[axis]),
          )
        }
      }
    } catch {
      /* Storage is optional. */
    }
  }
  function chooseSize(axis, value, { initial, max, min }) {
    const snapped = Math.max(min, Math.min(max, Math.round(value)))
    const next = snapped === initial ? null : snapped
    if (preferred[axis] === next) {
      return
    }
    preferred[axis] = next
    refreshSize()
  }
  for (const grip of grips) {
    const side = grip.dataset.side
    const vertical = side === 'top' || side === 'bottom'
    const axis = vertical ? 'rows' : 'columns'
    const coordinate = vertical ? 'clientY' : 'clientX'
    const direction = side === 'left' || side === 'top' ? -1 : 1
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0 || drag) {
        return
      }
      grip.setPointerCapture(event.pointerId)
      refreshSize()
      drag = {
        id: event.pointerId,
        start: event[coordinate],
        cells: Number(grip.getAttribute('aria-valuenow')),
      }
    })
    grip.addEventListener('pointermove', event => {
      if (drag?.id === event.pointerId) {
        const bounds = limits(axis)
        chooseSize(
          axis,
          drag.cells +
            (2 * direction * (event[coordinate] - drag.start)) / bounds.cell,
          bounds,
        )
      }
    })
    grip.addEventListener('lostpointercapture', event => {
      if (drag?.id !== event.pointerId) {
        return
      }
      drag = null
      persistSize()
    })
    grip.addEventListener('keydown', event => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) {
        return
      }
      const bounds = limits(axis)
      const { max, min } = bounds
      const current = Number(grip.getAttribute('aria-valuenow'))
      const next = {
        [vertical ? 'ArrowUp' : 'ArrowLeft']: current - direction,
        [vertical ? 'ArrowDown' : 'ArrowRight']: current + direction,
        Home: min,
        End: max,
      }[event.key]
      if (next === undefined) {
        return
      }
      event.preventDefault()
      chooseSize(axis, next, bounds)
      persistSize()
    })
  }
  resetSize.addEventListener('click', () => {
    if (!motion.matches) {
      resetSize.querySelector('svg').animate(
        [
          { transform: 'rotate(0deg)', opacity: 1 },
          { transform: 'rotate(-90deg)', offset: 0.6 },
          { transform: 'rotate(0deg)', opacity: 1 },
        ],
        { duration: 380, easing: 'ease-in-out' },
      )
    }
    preferred.columns = null
    preferred.rows = null
    pageReset?.reset()
    refreshSize()
    persistSize()
  })
  window.addEventListener('resize', refreshSize)
  refreshSize()
  return { measure, refreshReset }
}

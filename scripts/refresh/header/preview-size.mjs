/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs in the browser. */
/* global document, window, matchMedia */
import { mountPreviewLogo } from './preview-logo.mjs'
import {
  headerLayout,
  helpResizeDelay,
  minHelpColumns,
} from '../../../src/utils/terminal/help/resize.mts'
import { reportLayout } from '../../../src/utils/terminal/report-layout.mts'

// Use the Help window as the starting size for every command mockup.
const defaultColumns = 132

export function mountCommandPreview(reopen, list) {
  const view = document.querySelector('#view')
  const again = document.querySelector('#again')
  const { animateLogo, stopLogo } = mountPreviewLogo(view)
  const measure = mountPreviewSize(
    view.dataset.report ?? 'help',
    animateLogo,
    list,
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
  return { view, measure, setOpen }
}

function mountPreviewSize(name, animateLogo, list) {
  const minimum = name === 'help' ? minHelpColumns : 32
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  // The window stays centered, so moving either edge changes both sides.
  const stage = document.querySelector('.preview-stage')
  const terminal = document.querySelector('#console')
  const logo = terminal.querySelector('canvas.logo')
  const grips = document.querySelectorAll('.resize-grip')
  const sizeLabel = document.querySelector('#preview-dimensions')
  const resetSize = document.querySelector('#reset-size')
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
      const { compactImages, hasDate, sideBySide } = reportLayout(
        sizes.columns.current,
      )
      if (name === 'images') {
        terminal.toggleAttribute('data-compact-images', compactImages)
      }
      terminal.toggleAttribute('data-wide', sideBySide)
      terminal.toggleAttribute('data-hide-date', !hasDate)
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
    resetSize.disabled = preferred.columns === null && preferred.rows === null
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
  function chooseSize(axis, value) {
    const { initial, max, min } = limits(axis)
    const snapped = Math.max(min, Math.min(max, Math.round(value)))
    preferred[axis] = snapped === initial ? null : snapped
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
        chooseSize(
          axis,
          drag.cells +
            (2 * direction * (event[coordinate] - drag.start)) /
              limits(axis).cell,
        )
      }
    })
    grip.addEventListener('lostpointercapture', () => {
      drag = null
      persistSize()
    })
    grip.addEventListener('keydown', event => {
      const { max, min } = limits(axis)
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
      chooseSize(axis, next)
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
    refreshSize()
    persistSize()
  })
  window.addEventListener('resize', refreshSize)
  refreshSize()
  return measure
}

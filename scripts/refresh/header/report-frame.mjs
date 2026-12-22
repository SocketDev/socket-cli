/* global document, matchMedia */
import { mountImages } from './image-preview.mjs'
import { mountPreviewCsv, reportShortcut } from './preview-csv.mjs'
import { mac } from './preview-legend.mjs'
import { mountCommandPreview } from './preview-size.mjs'
import { createAlertBars } from '../../../src/utils/terminal/analytics-bars.mts'
import {
  reportLegend,
  zoomDirection,
} from '../../../src/utils/terminal/help/shortcuts.mts'

const { setOpen, view } = mountCommandPreview(reset)
const table = view.querySelector('.report-table')
const content = view.querySelector('[role="listbox"], .analytics-content')
const detail = view.querySelector('#report-detail, #detail')
const rows = [...content.querySelectorAll('[role="option"]')]
const charts = view.dataset.report === 'analytics'
const kind = charts ? 'analytics' : table ? 'table' : 'images'
let index = 0
let fullDetails = false
let imageAction
const shortcuts = () =>
  reportLegend(fullDetails ? 'details' : kind, mac, imageAction)
function setImageAction(action) {
  if (action !== imageAction) {
    imageAction = action
    legend.refresh(shortcuts())
  }
}
const target = () => (fullDetails ? detail : content)
const csv = mountPreviewCsv(target, shortcuts)
const { legend } = csv
const images =
  kind === 'images'
    ? mountImages({
        csv,
        onZoom: zoom,
        rows,
        select,
        setAction: setImageAction,
      })
    : undefined
const analytics = charts ? mountCharts() : undefined

function zoom(direction) {
  if (csv.editing) {
    return
  }
  const report = images ?? analytics
  report.zoom(direction)
  legend.feedback.press(direction > 0 ? 'plus' : 'minus')
  content.focus({ preventScroll: true })
}

function mountCharts() {
  const frames = content.querySelectorAll('[data-frame]')
  const intro = createAlertBars()
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  motion.addEventListener('change', intro.finish)
  let expanded = false
  let zoomed = false
  function show() {
    const next = zoomed ? (expanded ? 2 : 3) : Number(expanded)
    for (const frame of frames) {
      frame.hidden = Number(frame.dataset.frame) !== next
    }
    // Preserve the native bar widths for this layout. Counts never move.
    const frame = [...frames].find(item => !item.hidden && item.clientWidth)
    if (frame) {
      const bars = [...frame.querySelectorAll('[data-bar]')].map(element => {
        const edge = document.createElement('span')
        edge.style.width = '1ch'
        return {
          cells: element.textContent.length,
          draw(bar, tip) {
            element.textContent = bar
            if (tip) {
              edge.textContent = tip.glyph
              edge.style.opacity = String(tip.opacity)
              element.append(edge)
            }
          },
        }
      })
      intro.show(bars, !motion.matches)
    }
  }
  return {
    show,
    toggle() {
      expanded = !expanded
      show()
    },
    zoom(direction) {
      const next = direction > 0
      if (next !== zoomed) {
        zoomed = next
        show()
      }
    },
    close() {
      expanded = zoomed = false
      intro.finish()
      intro.dispose()
    },
  }
}

function select(next) {
  rows[index].ariaSelected = 'false'
  index = (next + rows.length) % rows.length
  const row = rows[index]
  row.ariaSelected = 'true'
  content.setAttribute('aria-activedescendant', row.id)
  // Let long URLs wrap at path boundaries, as they do in the terminal.
  detail.replaceChildren()
  for (const part of row.dataset.detail.split(/(?<=\/)(?!\/)/u)) {
    if (detail.hasChildNodes()) {
      detail.append(document.createElement('wbr'))
    }
    detail.append(part)
  }
  detail.scrollTop = 0
  images?.select(index)
  if (document.activeElement === content) {
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

function showDetails(open) {
  fullDetails = open
  view.toggleAttribute('data-full-details', open)
  table.hidden = open
  detail.scrollTop = 0
  legend.refresh(shortcuts())
  target().focus({ preventScroll: true })
}

function reset() {
  if (fullDetails) {
    showDetails(false)
  }
  images?.reset()
  csv.close()
  if (analytics) {
    analytics.show()
  } else {
    select(0)
  }
  content.scrollTo(0, 0)
}

content.addEventListener('click', event => {
  if (csv.editing) {
    return
  }
  if (event.target.closest('[data-alerts]')) {
    analytics.toggle()
  } else {
    const row = event.target.closest('[role="option"]')
    if (!row) {
      return
    }
    select(rows.indexOf(row))
    if (event.target.closest('[data-image-action]')) {
      images?.activate()
    }
  }
  content.focus({ preventScroll: true })
})

// Clicking a blank part of the mock terminal moves focus to the page body.
document.addEventListener('keydown', event => {
  if (
    event.defaultPrevented ||
    view.hidden ||
    view.dataset.version === 'v1' ||
    event.isComposing ||
    (event.target !== document.body && !view.contains(event.target)) ||
    document.querySelector('#preview-links:popover-open')
  ) {
    return
  }
  if (
    event.target === document.body &&
    !csv.editing &&
    ['ArrowUp', 'ArrowDown', '+', '=', '-', '−'].includes(event.key)
  ) {
    target().focus({ preventScroll: true })
  }
  if (images?.handle(event)) {
    event.preventDefault()
    return
  }
  if (csv.handle(event)) {
    images?.cancel()
    return
  }
  if (analytics && reportShortcut(event, 'a')) {
    event.preventDefault()
    if (!event.repeat) {
      analytics.toggle()
    }
    return
  }
  if (event.metaKey || event.altKey || event.ctrlKey) {
    return
  }
  const key = event.key.toLowerCase()
  const direction = zoomDirection(key)
  if (key === 'escape' && fullDetails) {
    showDetails(false)
    legend.feedback.press('escape')
  } else if (key === 'escape' || key === 'q') {
    analytics?.close()
    setOpen(false)
  } else if (
    table &&
    key === 'enter' &&
    (event.target === content || event.target === document.body)
  ) {
    showDetails(true)
  } else if (key === 'arrowdown' || key === 'arrowup') {
    view.setAttribute('data-keyboard', '')
    const step = key === 'arrowdown' ? 1 : -1
    if (fullDetails || analytics) {
      target().scrollBy(0, step * (fullDetails ? 24 : 60))
    } else {
      select(index + step)
    }
    // A new selection can rebuild the shortcuts.
    legend.feedback.press(key.slice(5))
  } else if (direction && (analytics || images)) {
    zoom(direction)
  } else {
    return
  }
  event.preventDefault()
})
reset()

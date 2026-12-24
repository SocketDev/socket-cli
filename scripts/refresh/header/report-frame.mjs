/* global document, getComputedStyle, matchMedia, ResizeObserver, window */
import { mountPreviewCsv, reportShortcut } from './preview-csv.mjs'
import { mountPreviewSplit } from './preview-resize.mjs'
import { mountCommandPreview } from './preview-size.mjs'
import { mountReportColumns } from './report-columns.mjs'
import { createAlertBars } from '../../../src/utils/terminal/analytics-bars.mts'
import {
  reportLegend,
  zoomDirection,
} from '../../../src/utils/terminal/help/shortcuts.mts'
import {
  createFieldExpansion,
  isThreatLinkOrPackage,
  reportDetailParts,
} from '../../../src/utils/terminal/report-layout.mts'

const table = document.querySelector('#view .report-table')
const preferences = {}
const split =
  table &&
  mountPreviewSplit(
    document.querySelector('.report-body .preview-divider'),
    () => refreshReset(),
  )
const { refreshReset, setOpen, view } = mountCommandPreview(
  reset,
  undefined,
  table
    ? {
        changed: () => split.changed() || preferences.columns?.changed(),
        reset() {
          split.reset()
          preferences.columns?.reset()
          setOpen(true)
          reset()
        },
      }
    : undefined,
)
const content = view.querySelector('[role="listbox"], .analytics-content')
const detail = view.querySelector('#report-detail, #detail')
const scroll = view.querySelector('.report-content')
const rows = [...content.querySelectorAll('[role="option"]')]
const charts = view.dataset.report === 'analytics'
const kind = charts ? 'analytics' : 'table'
let index = 0
let fullDetails = false
const shortcuts = () => reportLegend(fullDetails ? 'details' : kind)
const target = () => (fullDetails ? detail : content)
const csv = mountPreviewCsv(
  target,
  shortcuts,
  table
    ? {
        Details: () => showDetails(true),
        Back: () => showDetails(false),
      }
    : undefined,
)
const { legend } = csv
const analytics = charts ? mountCharts() : undefined
preferences.columns = table
  ? mountReportColumns(scroll, content, rows, {
      report: view.dataset.report,
      onReorder() {
        index = rows.findIndex(row => row.ariaSelected === 'true')
        revealRow(rows[index])
      },
      onChange: refreshReset,
    })
  : undefined

function zoom(direction) {
  if (csv.editing) {
    return
  }
  analytics?.zoom(direction)
  legend.feedback.press(direction > 0 ? 'plus' : 'minus')
  content.focus({ preventScroll: true })
}

function mountCharts() {
  const frames = [...content.querySelectorAll('[data-frame]')]
  const intro = createAlertBars()
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  motion.addEventListener('change', intro.finish)
  let expanded = false
  let zoomed = false
  function show() {
    const next = zoomed ? (expanded ? 2 : 3) : Number(expanded)
    for (const frame of frames) {
      const hidden = Number(frame.dataset.frame) !== next
      if (frame.hidden !== hidden) {
        frame.hidden = hidden
      }
    }
    // Preserve the native bar widths for this layout. Counts never move.
    const frame = frames.find(item => !item.hidden && item.clientWidth)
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
      return frame
    }
  }
  return {
    show,
    toggle() {
      const focused = document.activeElement.matches(
        '[data-alerts]:focus-visible',
      )
      expanded = !expanded
      const frame = show()
      if (focused) {
        frame?.querySelector('[data-alerts]')?.focus({ preventScroll: true })
      }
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

function revealRow(row) {
  if (!row) {
    return
  }
  const { bottom, top } = scroll.getBoundingClientRect()
  const headerBottom = scroll
    .querySelector('.report-columns')
    .getBoundingClientRect().bottom
  const bounds = row.getBoundingClientRect()
  if (bounds.top < Math.max(top, headerBottom)) {
    scroll.scrollTop += bounds.top - Math.max(top, headerBottom)
  } else if (bounds.bottom > bottom) {
    scroll.scrollTop += bounds.bottom - bottom
  }
}

function appendParts(parent, value) {
  for (const part of reportDetailParts(value)) {
    if (part.kind !== 'value') {
      const label = document.createElement('span')
      label.className = 'report-detail-' + part.kind
      label.textContent = part.text
      parent.append(label)
    } else {
      if (!part.text.includes('/')) {
        if (part.text) {
          parent.append(part.text)
        }
        continue
      }
      // Let long URLs wrap at path boundaries.
      for (const [position, text] of part.text
        .split(/(?<=\/)(?!\/)/u)
        .entries()) {
        if (position > 0) {
          parent.append(document.createElement('wbr'))
        }
        parent.append(text)
      }
    }
  }
}

// Only overflowing lines are controls. Recheck when the divider or font moves.
const expansion = createFieldExpansion()
const fields = new ResizeObserver(entries => {
  for (const { target: line } of entries) {
    if (!line.clientWidth) {
      continue
    }
    const wraps =
      line.clientHeight > parseFloat(getComputedStyle(line).lineHeight) + 1
    const open = expansion.update(
      Number(line.dataset.line),
      !fullDetails && (line.scrollWidth > line.clientWidth || wraps),
    )
    if (open !== undefined) {
      line.setAttribute('role', 'button')
      line.tabIndex = 0
      line.ariaExpanded = String(open)
    } else {
      line.removeAttribute('role')
      line.removeAttribute('tabindex')
      line.removeAttribute('aria-expanded')
    }
  }
})

function renderDetails(text) {
  fields.disconnect()
  expansion.clear()
  const fragment = document.createDocumentFragment()
  if (view.dataset.report !== 'threat-feed' || fullDetails) {
    appendParts(fragment, text)
    detail.replaceChildren(fragment)
    return
  }
  for (const [position, value] of text.split('\n').entries()) {
    if (position) {
      fragment.append('\n')
    }
    if (!isThreatLinkOrPackage(value)) {
      appendParts(fragment, value)
      continue
    }
    const line = document.createElement('span')
    line.dataset.line = String(position)
    line.className = 'report-detail-line'
    appendParts(line, value)
    fragment.append(line)
    fields.observe(line)
  }
  detail.replaceChildren(fragment)
}

function toggleLine(event) {
  const line = event.target.closest('.report-detail-line[aria-expanded]')
  if (!line || csv.editing) {
    return
  }
  if (event.type === 'keydown') {
    if (
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (event.key !== 'Enter' && event.key !== ' ')
    ) {
      return
    }
    event.preventDefault()
    if (event.repeat) {
      return
    }
  } else if (!window.getSelection()?.isCollapsed) {
    return
  }
  line.ariaExpanded = String(expansion.toggle(Number(line.dataset.line)))
}

if (view.dataset.report === 'threat-feed') {
  detail.addEventListener('click', toggleLine)
  detail.addEventListener('keydown', toggleLine)
}

function select(next) {
  if (!rows.length) {
    return
  }
  rows[index].ariaSelected = 'false'
  index = (next + rows.length) % rows.length
  const row = rows[index]
  row.ariaSelected = 'true'
  content.setAttribute('aria-activedescendant', row.id)
  renderDetails(row.dataset.detail)
  detail.scrollTop = 0
  if (document.activeElement === content) {
    if (!charts) {
      revealRow(row)
    }
  }
}

function showDetails(open) {
  if (csv.editing || !rows.length) {
    return
  }
  fullDetails = open
  view.toggleAttribute('data-full-details', open)
  table.hidden = open
  renderDetails(rows[index].dataset.detail)
  detail.scrollTop = 0
  legend.refresh(shortcuts())
  target().focus({ preventScroll: true })
}

function reset() {
  if (fullDetails) {
    showDetails(false)
  }
  csv.close()
  if (analytics) {
    analytics.show()
  } else {
    select(0)
  }
  scroll.scrollTo(0, 0)
}

content.addEventListener('click', event => {
  if (csv.editing) {
    return
  }
  if (event.target.closest('[data-alerts]')) {
    analytics.toggle()
    if (event.detail) {
      content.focus({ preventScroll: true })
    }
    return
  }
  const row = event.target.closest('[role="option"]')
  if (!row) {
    return
  }
  select(rows.indexOf(row))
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
  if (csv.handle(event)) {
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
    if (!fullDetails && event.target === detail) {
      // Let the browser scroll this pane without changing the selected row.
      return
    }
    // Keep moving through rows after sorting, resizing or expanding a field.
    // The next row replaces the current detail controls, so focus the list first.
    target().focus({ preventScroll: true })
    view.setAttribute('data-keyboard', '')
    const step = key === 'arrowdown' ? 1 : -1
    if (fullDetails || analytics) {
      target().scrollBy(0, step * (fullDetails ? 24 : 60))
    } else {
      select(index + step)
    }
    // A new selection can rebuild the shortcuts.
    legend.feedback.press(key.slice(5))
  } else if (direction && analytics) {
    zoom(direction)
  } else {
    return
  }
  event.preventDefault()
})
reset()
refreshReset()

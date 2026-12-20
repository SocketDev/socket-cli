/* global document, ResizeObserver */
import {
  changePreviewZoom,
  previewSize,
  previewZoom,
  zoomLimitFeedback,
} from '../../../src/utils/terminal/image-pixels.mts'
import {
  defaultImageSort,
  formatImageTable,
  imageControls,
  imageReasonPlacement,
  nextImageSort,
  statusInset,
} from '../../../src/utils/terminal/image-report.mts'
import { imageReportLine } from '../../../src/utils/terminal/report-layout.mts'
import { screenTitles } from '../../../src/utils/terminal/screen-titles.mts'

export function mountImages({ csv, onZoom, rows, select, setAction }) {
  // A mock-only notice belongs outside the report. Keep the rows in place.
  const notice = document.createElement('span')
  notice.setAttribute('role', 'status')
  document.querySelector('.chrome').append(notice)
  const previews = [...document.querySelectorAll('#image-preview img')]
  const mat = document.querySelector('#image-preview-art')
  const size = document.querySelector('#image-preview-size')
  const zoomIn = document.querySelector('#image-zoom-in')
  const zoomOut = document.querySelector('#image-zoom-out')
  let zoom = previewZoom.max
  const limit = zoomLimitFeedback(key => {
    zoomIn.toggleAttribute('data-limit', key === 'plus')
    zoomOut.toggleAttribute('data-limit', key === 'minus')
  })

  const grid = document.querySelector('#grid')
  const list = document.querySelector('#list')
  const dialog = document.querySelector('#image-reason')
  const previewKeys = rows.map(row => row.dataset.previewKey)
  function closeReason() {
    dialog.hidden = true
  }
  const bounds = document.querySelector('#image-rows')
  function placeReason() {
    if (dialog.hidden) {
      return
    }
    const icon = rows[selected].querySelector('[data-image-action="explain"]')
    const area = bounds.getBoundingClientRect()
    const cell = icon?.getBoundingClientRect()
    if (!cell || cell.bottom <= area.top || cell.top >= area.bottom) {
      closeReason()
      return
    }
    const { above, left, space } = imageReasonPlacement(
      area.width,
      area.height,
      cell.left + cell.width / 2 - area.left,
      cell.top - area.top,
      cell.bottom - area.top,
      dialog.offsetWidth,
    )
    dialog.style.left = left + 'px'
    dialog.style.top = above ? 'auto' : cell.bottom - area.top + 'px'
    dialog.style.bottom = above ? area.bottom - cell.top + 'px' : 'auto'
    dialog.style.maxHeight = space + 'px'
  }
  grid.addEventListener('scroll', placeReason)
  new ResizeObserver(placeReason).observe(bounds)
  function explain(index) {
    dialog.ariaLabel = table.hint(index)
    dialog.textContent = table.reason(index)
    dialog.hidden = false
    dialog.scrollTop = 0
    placeReason()
  }
  document.addEventListener('pointerdown', event => {
    if (!dialog.contains(event.target)) {
      closeReason()
    }
  })
  dialog.addEventListener('click', closeReason)
  list.addEventListener('contextmenu', event => {
    const row = event.target
      .closest('[data-image-action="explain"]')
      ?.closest('[role="option"]')
    if (csv.editing || !event.ctrlKey || !row) {
      return
    }
    event.preventDefault()
    list.focus({ preventScroll: true })
    select(rows.indexOf(row))
    explain(selected)
  })
  const terminal = document.querySelector('#console')
  const run = JSON.parse(document.querySelector('#image-table').dataset.run)
  const saveAll = document.querySelector('#save-all')
  const action = document.querySelector('#image-action')
  let compact
  let table
  let selected = 0
  let sort = defaultImageSort
  const controls = imageControls(
    index => table.action(index),
    () => table.eligible,
    async (index, operation) => {
      // The mock only changes fixture data. A recheck sees the same sample.
      if (operation === 'check') {
        return
      }
      if (!(await csv.pickFolder())) {
        return
      }
      notice.textContent = 'Mockup only. No images were written.'
      table.order.forEach((i, position) => {
        const image = run.images[i]
        if (
          (operation === 'all' || index === position) &&
          table.action(position) === 'save'
        ) {
          image.status = 'saved'
          run.csv[i + 1] = run.savedCsv[i + 1]
        }
      })
      const source = table.order[selected]
      drawRows()
      select(table.order.indexOf(source))
    },
    (label, shortcut, all) => {
      saveAll.disabled = !all
      setAction(shortcut)
      action.textContent = label
      action.hidden = !label
    },
  )
  saveAll.addEventListener('click', () => {
    if (csv.editing) {
      return
    }
    void controls.saveAll()
    list.focus({ preventScroll: true })
  })
  const headings = document.querySelector('#headings')
  function sortRows(event) {
    const button = event.target.closest('button')
    if (
      !button ||
      csv.editing ||
      (event.type === 'contextmenu' && !event.ctrlKey)
    ) {
      return
    }
    event.preventDefault()
    const source = table.order[selected]
    sort = nextImageSort(sort, Number(button.dataset.column))
    drawRows()
    list.focus({ preventScroll: true })
    select(table.order.indexOf(source))
  }
  headings.addEventListener('click', sortRows)
  headings.addEventListener('contextmenu', sortRows)
  function drawRows() {
    compact = terminal.hasAttribute('data-compact-images')
    table = formatImageTable(
      run.images,
      false,
      file => file.slice('logos/'.length),
      text => text,
      'interactive',
      sort,
    )
    saveAll.hidden = !table.saveAll
    saveAll.textContent = table.saveAll
    document.querySelector('legend').textContent =
      screenTitles.images + ' · ' + table.summary
    document.querySelector('#download').href =
      'data:text/csv;charset=utf-8,' + encodeURIComponent(run.csv.join('\r\n'))
    const columns = table.columns(compact)
    const start = table.statusOffset(compact) + statusInset.length
    function line(node, cells, button) {
      const text = imageReportLine(cells, columns)
      const label = cells[3].trim()
      button.textContent = label
      // The two-cell icon slot uses one space of padding for narrow glyphs.
      button.style.marginInlineEnd = label.length - 2 + 'ch'
      node.replaceChildren(
        text.slice(0, start),
        button,
        text.slice(start + label.length),
      )
    }
    headings.replaceChildren()
    for (const column of columns) {
      const header = table.headers[column]
      const button = document.createElement('button')
      button.textContent = header.trim()
      button.type = 'button'
      button.title =
        sort.column === column
          ? sort.descending
            ? 'Descending ↓'
            : 'Ascending ↑'
          : 'Sort by ' + button.textContent
      button.dataset.column = column
      button.toggleAttribute('data-sorted', sort.column === column)
      if (headings.childNodes.length) {
        headings.append('  ')
      }
      const padding = ' '.repeat(header.length - button.textContent.length)
      if (column < 3) {
        headings.append(padding, button)
      } else {
        headings.append(button, padding)
      }
    }
    for (const [i, row] of rows.entries()) {
      const cells = table.rows[i]
      const detail = table.detail(i)
      const operation = table.action(i)
      row.dataset.previewKey = previewKeys[table.order[i]]
      const status = table.status(i)
      const explains = table.explains(i)
      const clickable = explains || operation === 'save'
      const button = document.createElement(clickable ? 'button' : 'span')
      button.dataset.status = status
      button.title = table.hint(i)
      button.ariaLabel = button.title
      if (clickable) {
        button.type = 'button'
        button.tabIndex = -1
        if (explains) {
          button.dataset.imageAction = 'explain'
          button.setAttribute('aria-haspopup', 'dialog')
        } else {
          button.dataset.imageAction = 'save'
        }
      } else {
        button.setAttribute('role', 'img')
      }
      line(row, cells, button)
      row.dataset.detail = detail
      if (row.ariaSelected === 'true') {
        document.querySelector('#detail').textContent = detail
        selected = i
        controls.select(i)
      }
    }
  }
  drawRows()
  new ResizeObserver(() => {
    if (compact !== terminal.hasAttribute('data-compact-images')) {
      drawRows()
    }
  }).observe(grid)

  function updatePreview(row) {
    for (const image of previews) {
      image.hidden = image.dataset.preview !== row.dataset.previewKey
      image.alt = image.hidden ? '' : row.dataset.detail.split('\n', 1)[0]
    }
    refreshZoom()
  }

  function refreshZoom() {
    const image = previews.find(node => !node.hidden)
    size.textContent = image?.naturalWidth
      ? previewSize(image.naturalWidth, image.naturalHeight, zoom)
      : ''
    mat.style.setProperty('--image-zoom', zoom / previewZoom.max)
    zoomIn.disabled = zoom === previewZoom.max
    zoomOut.disabled = zoom === previewZoom.min
    if (zoomIn.disabled) {
      zoomIn.removeAttribute('data-pressed')
    }
    if (zoomOut.disabled) {
      zoomOut.removeAttribute('data-pressed')
    }
  }

  for (const image of previews) {
    image.addEventListener('load', refreshZoom)
  }
  for (const [button, direction] of [
    [zoomIn, 1],
    [zoomOut, -1],
  ]) {
    button.addEventListener('click', () => onZoom(direction))
    // Disabled buttons receive pointer events but do not fire click.
    button.addEventListener('pointerdown', event => {
      if (button.disabled && event.button === 0) {
        onZoom(direction)
      }
    })
  }
  return {
    select(index) {
      closeReason()
      selected = index
      controls.select(index)
      updatePreview(rows[index])
    },
    activate() {
      if (table.explains(selected)) {
        explain(selected)
      } else {
        void controls.activate()
      }
    },
    handle(event) {
      if (csv.editing) {
        return false
      }
      if (!dialog.hidden) {
        closeReason()
        if (event.key === 'Escape') {
          return true
        }
      }
      if (
        (event.target !== list && event.target !== document.body) ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey
      ) {
        return false
      }
      if (event.key === 's' && table.eligible) {
        if (!event.repeat) {
          void controls.saveAll()
        }
        return true
      }
      if (event.key !== 'Enter') {
        return false
      }
      if (!event.repeat) {
        void controls.activate()
      }
      return true
    },
    cancel: closeReason,
    zoom(direction) {
      const next = changePreviewZoom(zoom, direction)
      if (zoom === next) {
        limit.press(direction)
      } else {
        limit.clear()
        zoom = next
        refreshZoom()
      }
    },
    reset() {
      notice.textContent = ''
      limit.clear()
      zoom = previewZoom.max
    },
  }
}

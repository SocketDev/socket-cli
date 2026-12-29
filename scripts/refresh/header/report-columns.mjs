/* global getComputedStyle, ResizeObserver, window */
/* eslint-disable n/no-unsupported-features/node-builtins -- Storage belongs to the preview browser. */
import { mountHorizontalResize } from './preview-resize.mjs'
import {
  columnTracks,
  createReportColumns,
  maxWidth,
  reportColumnSize,
  sortReportRows,
} from '../../../src/utils/terminal/report-columns.mts'

export function mountReportColumns(
  scroll,
  list,
  rows,
  { onChange, onReorder, report },
) {
  const heading = scroll.querySelector('.report-columns')
  const original = rows.slice()
  const columns = [...heading.querySelectorAll('.report-column')].map(
    (element, index) => {
      const sort = element.querySelector('.report-sort')
      const handle = element.querySelector('.report-resize')
      const name = sort.textContent
      const size = reportColumnSize(
        name,
        original.map(row => row.children[index].textContent),
        element.hasAttribute('data-date'),
      )
      return { element, sort, handle, name, ...size }
    },
  )
  const key = `socket-cli.${report}-preview.table.v1`
  const state = createReportColumns(columns)
  const { widths } = state

  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? '{}')
    if (
      Number.isInteger(saved?.sortColumn) &&
      saved.sortColumn >= 0 &&
      saved.sortColumn < columns.length &&
      (saved.direction === 1 || saved.direction === -1)
    ) {
      state.sortColumn = saved.sortColumn
      state.direction = saved.direction
    }
    if (Array.isArray(saved?.widths)) {
      for (const [index, column] of columns.entries()) {
        const width = saved.widths[index]
        if (width === 'fit') {
          widths[index] = width
        } else if (Number.isFinite(width) && width > 0 && width <= maxWidth) {
          widths[index] = Math.max(column.minimum, width)
        }
      }
    }
  } catch {
    // The controls also work when storage is unavailable.
  }

  function changed() {
    return state.sortColumn >= 0 || widths.some(width => width !== null)
  }

  function persist() {
    const { direction, sortColumn } = state
    try {
      if (changed()) {
        window.localStorage.setItem(
          key,
          JSON.stringify({ direction, sortColumn, widths }),
        )
      } else {
        window.localStorage.removeItem(key)
      }
    } catch {
      // Keep the current settings in memory.
    }
    onChange()
  }

  function updateOrder() {
    const { direction, sortColumn } = state
    for (const [index, { name, sort }] of columns.entries()) {
      if (index === sortColumn) {
        const order = direction > 0 ? 'ascending' : 'descending'
        sort.dataset.sort = order
        sort.setAttribute('aria-label', name + ', sorted ' + order)
      } else {
        delete sort.dataset.sort
        sort.removeAttribute('aria-label')
      }
    }
    const date = columns[sortColumn]?.element.hasAttribute('data-date')
    const order =
      sortColumn < 0
        ? original
        : sortReportRows(
            original,
            direction,
            row =>
              date
                ? row.dataset.timestamp
                : row.children[sortColumn].textContent,
            date,
          )
    if (order.some((row, index) => rows[index] !== row)) {
      rows.splice(0, rows.length, ...order)
      list.append(...rows)
    }
    // Reveal the selected row even when the rows were already in order.
    onReorder()
  }

  scroll.setAttribute('data-column-fit', '')

  let available
  function measureWidth() {
    // Measure the two-cell marker instead of guessing the current font width.
    const { cell } = metrics(0)
    if (!cell || !scroll.clientWidth) {
      return
    }
    const next = Math.round(scroll.clientWidth / cell) - 3
    if (next !== available) {
      available = next
      updateWidths()
    }
  }

  function updateWidths() {
    if (available === undefined) {
      return
    }
    const tracks = columnTracks(columns, widths, available)
    const cells = tracks.reduce((sum, value) => sum + value, 3)
    scroll.style.setProperty('--report-minimum', cells + 'ch')
    scroll.style.setProperty(
      '--report-tracks',
      tracks.map(value => value + 'ch').join(' '),
    )
  }
  const observer = new ResizeObserver(measureWidth)
  observer.observe(scroll)
  observer.observe(heading)

  function metrics(index) {
    const tracks = getComputedStyle(heading).gridTemplateColumns.split(' ')
    const cell = Number.parseFloat(tracks[0]) / 2
    return { cell, start: Number.parseFloat(tracks[index + 1]) / cell }
  }

  function resize(index, width) {
    // Keep the gap between the sort arrow and the 24px grip clickable.
    // Auto widths still follow the native terminal's column layout.
    const cells = Math.max(columns[index].name.length + 6, width)
    if (state.resize(index, cells, i => metrics(i).start)) {
      updateWidths()
    }
  }

  for (const [index, { element, handle, sort }] of columns.entries()) {
    sort.addEventListener('click', () => {
      state.sort(index)
      updateOrder()
      persist()
    })

    element.title = 'Double-click to fit column'
    sort.title = 'Sort by ' + sort.textContent
    function fit() {
      widths[index] = 'fit'
      updateWidths()
      persist()
    }
    element.addEventListener('dblclick', event => {
      if (!sort.contains(event.target)) {
        fit()
      }
    })
    handle.addEventListener('click', event => {
      if (event.detail === 0) {
        fit()
      }
    })
    mountHorizontalResize(
      handle,
      () => metrics(index),
      width => resize(index, width),
      persist,
    )
  }
  measureWidth()
  if (state.sortColumn >= 0) {
    updateOrder()
  }

  return {
    changed,
    reset() {
      state.sortColumn = -1
      state.direction = 1
      widths.fill(null)
      updateWidths()
      updateOrder()
      persist()
    },
  }
}

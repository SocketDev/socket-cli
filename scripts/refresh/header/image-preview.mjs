/* global document, mac */
import { mountPreviewCsv } from './preview-csv.mjs'
import { mountPreviewSize } from './preview-size.mjs'
import {
  reportLegend,
  zoomDirection,
} from '../../../src/utils/terminal/help/shortcuts.mts'
import {
  changePreviewZoom,
  previewSize,
  previewZoom,
} from '../../../src/utils/terminal/image-pixels.mts'

const view = document.querySelector('#view')
const list = document.querySelector('#list')
const detail = document.querySelector('#detail')
const previews = [...document.querySelectorAll('#image-preview img')]
const mat = document.querySelector('#image-preview-art')
const size = document.querySelector('#image-preview-size')
const zoomIn = document.querySelector('#image-zoom-in')
const zoomOut = document.querySelector('#image-zoom-out')
const again = document.querySelector('#again')
const rows = [...list.querySelectorAll('[role="option"]')]
const csv = mountPreviewCsv(
  () => list,
  () => reportLegend('images', mac),
)
const { legend } = csv
let index = 0
let zoom = previewZoom.max

function select(next) {
  rows[index].ariaSelected = 'false'
  index = (next + rows.length) % rows.length
  const row = rows[index]
  row.ariaSelected = 'true'
  list.setAttribute('aria-activedescendant', row.id)
  detail.textContent = row.dataset.detail
  updatePreview(row)
  list.focus({ preventScroll: true })
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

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
}

function adjustZoom(direction) {
  if (!csv.editing) {
    zoom = changePreviewZoom(zoom, direction)
    refreshZoom()
    legend.feedback.press(direction > 0 ? 'plus' : 'minus')
  }
}

for (const image of previews) {
  image.addEventListener('load', refreshZoom)
}
zoomIn.addEventListener('click', () => adjustZoom(1))
zoomOut.addEventListener('click', () => adjustZoom(-1))
again.addEventListener('click', () => {
  view.hidden = false
  again.hidden = true
  csv.close()
  zoom = previewZoom.max
  select(0)
})
rows.forEach((row, i) =>
  row.addEventListener('click', () => {
    if (!csv.editing) {
      select(i)
    }
  }),
)
document.addEventListener('keydown', event => {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    view.hidden
  ) {
    return
  }
  const { key } = event
  if (csv.handle(event)) {
    return
  }
  const direction = zoomDirection(key)
  if (direction) {
    adjustZoom(direction)
  } else if (key === 'ArrowDown' || key === 'ArrowUp') {
    legend.feedback.press(key === 'ArrowDown' ? 'down' : 'up')
    select(index + (key === 'ArrowDown' ? 1 : -1))
  } else if (key === 'q' || key === 'Escape') {
    view.hidden = true
    again.hidden = false
    again.focus()
  } else {
    return
  }
  event.preventDefault()
})

updatePreview(rows[index])
mountPreviewSize('images')
list.focus({ preventScroll: true })

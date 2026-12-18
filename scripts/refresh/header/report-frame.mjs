/* global document, mac */
import { mountPreviewCsv } from './preview-csv.mjs'
import { mountPreviewSize } from './preview-size.mjs'
import { reportLegend } from '../../../src/utils/terminal/help/shortcuts.mts'

const view = document.querySelector('#view')
const content = view.querySelector('.report-content')
const frames = content.querySelectorAll('[data-frame]')
const rows = [...content.querySelectorAll('[data-row]')]
const table = view.querySelector('.report-table')
const again = document.querySelector('#again')
const detail = view.querySelector('#report-detail')
const charts = view.dataset.report === 'analytics'
const shortcuts = () =>
  reportLegend(
    charts ? 'analytics' : fullDetails ? 'details' : 'table',
    mac,
    true,
  )
let index = 0
let expanded = false
let zoom = false
let fullDetails = false
const csv = mountPreviewCsv(() => (fullDetails ? detail : content), shortcuts)
const { legend } = csv

function display(next) {
  if (charts) {
    index = next
    for (const frame of frames) {
      frame.hidden = Number(frame.dataset.frame) !== index
    }
  } else {
    rows[index].ariaSelected = 'false'
    index = (next + rows.length) % rows.length
    const row = rows[index]
    row.ariaSelected = 'true'
    content.setAttribute('aria-activedescendant', row.id)
    detail.textContent = row.dataset.detail
    detail.scrollTop = 0
    if (document.activeElement === content) {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }
}

content.addEventListener('click', event => {
  const row = event.target.closest('[data-row]')
  if (row && !csv.editing) {
    display(Number(row.dataset.row))
    content.focus({ preventScroll: true })
  }
})
function showDetails(open) {
  fullDetails = open
  view.toggleAttribute('data-full-details', open)
  table.hidden = open
  detail.scrollTop = 0
  legend.refresh(shortcuts())
  const target = open ? detail : content
  target.focus({ preventScroll: true })
}

again.addEventListener('click', () => {
  again.hidden = true
  view.hidden = false
  expanded = zoom = false
  if (detail) {
    showDetails(false)
  }
  csv.close()
  display(0)
  content.scrollTo(0, 0)
  content.focus()
})
view.addEventListener('keydown', event => {
  if (event.metaKey || event.altKey || event.ctrlKey) {
    return
  }
  if (csv.handle(event) || event.defaultPrevented) {
    return
  }
  const key = event.key.toLowerCase()
  if (key === 'escape' && fullDetails) {
    showDetails(false)
    legend.feedback.press('escape')
  } else if (key === 'escape' || key === 'q') {
    view.hidden = true
    again.hidden = false
    again.focus()
  } else if (!charts && key === 'enter' && event.target === content) {
    showDetails(true)
  } else if (key === 'arrowdown' || key === 'arrowup') {
    legend.feedback.press(key.slice(5))
    const step = key === 'arrowdown' ? 1 : -1
    if (fullDetails) {
      detail.scrollBy(0, step * 24)
    } else if (charts) {
      content.scrollBy(0, step * 60)
    } else {
      display(index + step)
    }
  } else if (charts && ['a', '+', '=', '-'].includes(key)) {
    if (key === 'a') {
      expanded = !expanded
      legend.feedback.press('a')
    } else {
      zoom = key !== '-'
      legend.feedback.press(zoom ? 'plus' : 'minus')
    }
    display(zoom ? (expanded ? 2 : 3) : Number(expanded))
  } else {
    return
  }
  event.preventDefault()
})
display(0)
mountPreviewSize(view.dataset.report)
content.focus({ preventScroll: true })

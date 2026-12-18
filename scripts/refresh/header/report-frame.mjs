/* global document, mac */
import { mountPreviewLegend } from './preview-legend.mjs'
import { mountPreviewSize } from './preview-size.mjs'
import { reportLegend } from '../../../src/utils/terminal/help/shortcuts.mts'

const view = document.querySelector('#view')
const content = view.querySelector('.report-content')
const frames = [...content.querySelectorAll('pre')]
const again = document.querySelector('#again')
const selected = document.querySelector('#selection')
const charts = view.dataset.report === 'analytics'
const shortcuts = () => reportLegend(charts ? 'analytics' : 'table', mac, zoom)
let index = 0
let expanded = false
let zoom = false
const legend = mountPreviewLegend(shortcuts())

function display(next) {
  frames[index].hidden = true
  index = (next + frames.length) % frames.length
  frames[index].hidden = false
}

content.addEventListener('click', event => {
  const row = event.target.closest('[data-row]')
  if (row) {
    display(Number(row.dataset.row))
    content.focus({ preventScroll: true })
  }
})
again.addEventListener('click', () => {
  selected.hidden = true
  again.hidden = true
  view.hidden = false
  expanded = zoom = false
  legend.refresh(shortcuts())
  display(0)
  content.scrollTo(0, 0)
  content.focus()
})
view.addEventListener('keydown', event => {
  if (event.metaKey || event.altKey || event.ctrlKey) {
    return
  }
  const key = event.key.toLowerCase()
  if (key === 'escape' || key === 'q' || (!charts && key === 'enter')) {
    if (key === 'enter') {
      selected.textContent = 'Last selection:\n' + frames[index].dataset.detail
      selected.hidden = false
    }
    view.hidden = true
    again.hidden = false
    again.focus()
  } else if (key === 'arrowdown' || key === 'arrowup') {
    legend.feedback.press(key.slice(5))
    const step = key === 'arrowdown' ? 1 : -1
    if (charts) {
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
      legend.refresh(shortcuts())
      legend.feedback.press(zoom ? 'plus' : 'minus')
    }
    display(zoom ? (expanded ? 2 : 3) : Number(expanded))
  } else {
    return
  }
  event.preventDefault()
})
mountPreviewSize(view.dataset.report)
content.focus({ preventScroll: true })

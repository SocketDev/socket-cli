/* global document, mac */
import { mountPreviewLegend } from './preview-legend.mjs'
import { mountPreviewSize } from './preview-size.mjs'
import { saveDestination } from '../../../src/commands/optimize/images/view.mts'
import { reportLegend } from '../../../src/utils/terminal/help/shortcuts.mts'

const view = document.querySelector('#view')
const list = document.querySelector('#list')
const detail = document.querySelector('#detail')
const hint = document.querySelector('#hint')
const link = document.querySelector('#export')
const input = document.querySelector('#destination')
const download = document.querySelector('#download')
const again = document.querySelector('#again')
const rows = [...list.querySelectorAll('[role="option"]')]
const legend = mountPreviewLegend(reportLegend('images', mac))
let index = 0

function select(next) {
  rows[index].ariaSelected = 'false'
  index = (next + rows.length) % rows.length
  const row = rows[index]
  row.ariaSelected = 'true'
  list.setAttribute('aria-activedescendant', row.id)
  detail.textContent = row.dataset.detail
  list.focus({ preventScroll: true })
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function edit(value) {
  link.hidden = true
  input.hidden = false
  input.value = value
  input.focus()
  hint.textContent = ''
  hint.hidden = true
  legend.refresh(reportLegend('save', mac))
}

function close(message = '') {
  input.hidden = true
  link.hidden = false
  hint.textContent = message
  hint.hidden = !message
  legend.refresh(reportLegend('images', mac))
  list.focus({ preventScroll: true })
}

function save() {
  try {
    const path = saveDestination(input.value)
    // The browser owns the download folder. Never send a path to the server.
    const name = path.split(/[/\\]/u).pop()
    download.download = name
    download.click()
    close('Download requested for ' + name)
  } catch (error) {
    hint.hidden = false
    hint.textContent = error.message
  }
}

link.addEventListener('click', () => edit(':save '))
again.addEventListener('click', () => {
  view.hidden = false
  again.hidden = true
  close()
  select(0)
})
rows.forEach((row, i) =>
  row.addEventListener('click', () => {
    if (input.hidden) {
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
  if (!input.hidden) {
    if (key === 'Escape') {
      event.preventDefault()
      close()
      legend.feedback.press('escape')
    } else if (
      key === 'Enter' &&
      event.target === input &&
      !event.isComposing
    ) {
      event.preventDefault()
      legend.feedback.press('enter')
      save()
    }
    return
  }
  if (key === ':') {
    edit(':')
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

mountPreviewSize('images')
list.focus({ preventScroll: true })

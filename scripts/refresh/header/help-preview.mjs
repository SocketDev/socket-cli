/* eslint-disable n/no-unsupported-features/node-builtins -- This module runs inside the browser preview. */
/* global window, document, ResizeObserver */
import { mac, mountPreviewLegend } from './preview-legend.mjs'
import { mountCommandPreview } from './preview-size.mjs'
import {
  detailColumns,
  detailLeader,
} from '../../../src/utils/terminal/help/detail-layout.mts'
import { helpLegend } from '../../../src/utils/terminal/help/shortcuts.mts'

const list = document.querySelector('#list')
const heads = [...list.querySelectorAll(':scope > details > summary')]
const { measure, setOpen, view } = mountCommandPreview(() => {
  focusedSummary?.focus({ preventScroll: true })
  list.scrollTop = scrollTop
  savePosition()
}, list)
const { feedback, keys } = mountPreviewLegend(helpLegend(mac, true))

const positionKey = 'socket-cli.help-preview.position.v1'
const commandPanels = [...list.querySelectorAll('[data-cmd]')]
let focusedSummary
let restoringCommand
let restoring = false
let scrollTop = 0

function readPosition() {
  try {
    const position = JSON.parse(window.localStorage.getItem(positionKey))
    return position?.hash === window.location.hash ? position : undefined
  } catch {
    return undefined
  }
}

function savePosition() {
  if (restoring) {
    return
  }
  if (!view.hidden) {
    scrollTop = list.scrollTop
  }
  const section = list.querySelector(':scope > details[open]')
  if (!section) {
    return
  }
  try {
    window.localStorage.setItem(
      positionKey,
      JSON.stringify({
        hash: window.location.hash,
        section: section.firstElementChild.textContent,
        command: section.querySelector('[data-cmd][open]')?.dataset.cmd,
        focusedSection: heads.includes(focusedSummary)
          ? focusedSummary.textContent
          : undefined,
        focusedCommand: focusedSummary?.parentElement.dataset.cmd,
        keyboard: list.hasAttribute('data-keyboard'),
        scrollTop,
        hidden: view.hidden,
      }),
    )
  } catch {
    // Standalone files can have storage disabled.
  }
}

function openHelp(position) {
  const command = commandPanels.find(
    item =>
      item.dataset.cmd ===
      (position ? position.command : window.location.hash.slice(1)),
  )
  const heading =
    heads.find(head => head.textContent === position?.section) ??
    command?.closest('[name="help-sections"]').firstElementChild ??
    heads[0]
  const section = heading.parentElement
  const expanded =
    command?.closest('[name="help-sections"]') === section ? command : undefined
  const focused = commandPanels.find(
    item =>
      item.dataset.cmd === position?.focusedCommand &&
      item.closest('[name="help-sections"]') === section,
  )

  restoring = true
  view.hidden = false
  section.open = true
  const previous = list.querySelector('[data-cmd][open]')
  if (previous && previous !== expanded) {
    previous.open = false
  }
  if (expanded && !expanded.open) {
    // The toggle handler normally scrolls newly opened commands into view.
    // Keep the saved scroll offset when restoring an expanded command.
    restoringCommand = position ? expanded : undefined
    expanded.open = true
  }
  list.toggleAttribute('data-keyboard', Boolean(position?.keyboard))
  focusedSummary =
    (focused ?? (!position && expanded))?.firstElementChild ??
    heads.find(head => head.textContent === position?.focusedSection) ??
    heading
  focusedSummary.focus({
    preventScroll: true,
    focusVisible: Boolean(position?.keyboard),
  })
  scrollTop = Number.isFinite(position?.scrollTop) ? position.scrollTop : 0
  list.scrollTop = scrollTop
  setOpen(!position?.hidden)
  restoring = false
}

window.addEventListener('hashchange', () => {
  openHelp()
  savePosition()
})
window.addEventListener('pagehide', savePosition)
list.addEventListener('scroll', savePosition)
list.addEventListener('focusin', event => {
  if (event.target.matches('summary')) {
    focusedSummary = event.target
    savePosition()
  }
})
list.addEventListener('pointermove', () => {
  if (list.hasAttribute('data-keyboard')) {
    list.removeAttribute('data-keyboard')
    savePosition()
  }
})
// Categories always have one open panel. The nested command can close.
list.addEventListener('click', event => {
  if (event.target.closest('#list > details[open] > summary')) {
    event.preventDefault()
  }
})
list.addEventListener(
  'toggle',
  event => {
    const item = event.target
    if (!item.open && item.getAttribute('name') === 'help-sections') {
      item.querySelector('[data-cmd][open]')?.removeAttribute('open')
    }
    if (item.open && item.hasAttribute('data-cmd')) {
      layoutOpenDetails()
    }
    if (item === restoringCommand) {
      restoringCommand = undefined
    } else if (item.open && item.hasAttribute('data-cmd')) {
      // Keep the heading in view when a longer sibling collapses above it.
      if (item.offsetHeight > list.clientHeight - 8) {
        item.firstElementChild.scrollIntoView({ block: 'start' })
      } else {
        item.scrollIntoView({ block: 'nearest' })
      }
    }
    savePosition()
  },
  true,
)
view.addEventListener('keydown', e => {
  if (
    e.isComposing ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey ||
    !e.target.matches('summary')
  ) {
    return
  }
  const shortcut = e.key.replace(/^Arrow/u, '').toLowerCase()
  if (shortcut === 'left' || keys.has(shortcut)) {
    feedback.press(shortcut)
  }
  const item = e.target.parentElement
  const command = item.hasAttribute('data-cmd')
  const section = command ? item.closest('[name="help-sections"]') : item
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    list.setAttribute('data-keyboard', '')
    const down = e.key === 'ArrowDown'
    if (command) {
      const next = down ? item.nextElementSibling : item.previousElementSibling
      if (next) {
        next.firstElementChild.focus()
      } else if (!down) {
        section.firstElementChild.focus()
      }
      return
    }
    const index = heads.indexOf(e.target)
    // Keep the open section in place until the user confirms the move.
    heads[index + (down ? 1 : -1)]?.focus()
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    item.open = true
    if (!command) {
      section.querySelector('.commands summary').focus()
    }
  } else if (command && (e.key === 'ArrowLeft' || e.key === 'Escape')) {
    e.preventDefault()
    if (item.open) {
      item.open = false
    } else {
      section.firstElementChild.focus()
    }
  } else if (e.key === 'PageDown' || e.key === 'PageUp') {
    e.preventDefault()
    list.scrollBy(0, (e.key === 'PageDown' ? 1 : -1) * list.clientHeight)
  } else if (e.key === 'q' || e.key === 'Escape') {
    e.preventDefault()
    feedback.clear()
    scrollTop = list.scrollTop
    setOpen(false)
    savePosition()
  }
})

function layoutOpenDetails() {
  const details = list.querySelector('[data-cmd][open] > dl')
  if (!details?.clientWidth) {
    return
  }
  const style = window.getComputedStyle(details)
  const width =
    details.clientWidth -
    parseFloat(style.paddingLeft) -
    parseFloat(style.paddingRight)
  const available = Math.floor(width / measure.getBoundingClientRect().width)
  const leaders = Array.from(details.querySelectorAll('.detail-leader'))
  const labels = leaders.map(leader => leader.previousSibling.textContent)
  const lengths = Array.from(
    details.querySelectorAll('dd'),
    node => node.textContent.length,
  )
  const columns = detailColumns(labels, available, Math.max(...lengths))
  const columnWidth = columns + 'ch'
  if (details.style.getPropertyValue('--detail-columns') === columnWidth) {
    return
  }
  details.style.setProperty('--detail-columns', columnWidth)
  for (const [index, leader] of leaders.entries()) {
    const dots = detailLeader(labels[index], columns)
    leader.textContent = dots
    leader.closest('div').classList.toggle('detail-stacked', dots.length === 0)
  }
}

new ResizeObserver(layoutOpenDetails).observe(list)
openHelp(readPosition())

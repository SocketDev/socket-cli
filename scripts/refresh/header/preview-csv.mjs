/* global bindModifierLink, canActivateLink, document, mac */
import { mountPreviewLegend } from './preview-legend.mjs'
import { reportLegend } from '../../../src/utils/terminal/help/shortcuts.mts'
import { saveDestination } from '../../../src/utils/terminal/report-actions.mts'

export function mountPreviewCsv(focusTarget, groups) {
  const legend = mountPreviewLegend(groups())
  const hint = document.querySelector('#hint')
  const link = document.querySelector('#export')
  const input = document.querySelector('#destination')
  const download = document.querySelector('#download')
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
    legend.refresh(groups())
    focusTarget().focus({ preventScroll: true })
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

  bindModifierLink(link, 'save CSV')
  link.addEventListener('click', event => {
    if (canActivateLink(event)) {
      link.classList.remove('modifier-link-hover')
      edit(':save ')
    }
  })

  function handle(event) {
    if (!input.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
        legend.feedback.press('escape')
      } else if (
        event.key === 'Enter' &&
        event.target === input &&
        !event.isComposing
      ) {
        event.preventDefault()
        legend.feedback.press('enter')
        save()
      }
      return true
    }
    if (event.key === ':') {
      event.preventDefault()
      edit(':')
      return true
    }
    return false
  }

  return {
    legend,
    close,
    handle,
    get editing() {
      return !input.hidden
    },
  }
}

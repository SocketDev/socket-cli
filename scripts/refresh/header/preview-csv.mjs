/* global document */
import { mac, mountPreviewLegend } from './preview-legend.mjs'
import {
  csvHint,
  csvName,
} from '../../../src/utils/terminal/report-actions.mts'

export function reportShortcut(event, key) {
  return (
    event.key === key &&
    !event.altKey &&
    !event.shiftKey &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  )
}

export function mountPreviewCsv(focusTarget, groups) {
  const legend = mountPreviewLegend(groups())
  const hint = document.querySelector('#hint')
  const link = document.querySelector('#export')
  const download = document.querySelector('#download')
  const name = csvName(document.querySelector('#view').dataset.report)
  let busy = false
  function close(message = '') {
    hint.textContent = message
    hint.hidden = !message
    focusTarget().focus({ preventScroll: true })
  }

  async function pick(folder) {
    if (busy) {
      return false
    }
    busy = true
    let message = ''
    try {
      if (folder) {
        // These are sample rows. Never ask for write access to a real folder.
        if (!globalThis.showDirectoryPicker) {
          throw new Error(
            'Open this mockup in Chrome or Edge to pick a folder.',
          )
        }
        await globalThis.showDirectoryPicker()
      } else if (globalThis.showSaveFilePicker) {
        const file = await globalThis.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }],
          excludeAcceptAllOption: true,
        })
        if (!/\.csv$/iu.test(file.name)) {
          throw new Error('Choose a file ending in .csv.')
        }
        const writer = await file.createWritable()
        try {
          await writer.write(decodeURIComponent(download.href.split(',')[1]))
          await writer.close()
        } catch (error) {
          await writer.abort().catch(() => {})
          throw error
        }
        message = 'Saved ' + file.name
      } else {
        download.download = name
        download.click()
        message = 'Download requested for ' + name
      }
      return true
    } catch (error) {
      if (error.name !== 'AbortError') {
        message = error.message
      }
      return false
    } finally {
      busy = false
      close(message)
    }
  }

  link.title = csvHint(mac)
  link.setAttribute('aria-keyshortcuts', mac ? 'Meta+s' : 'Control+s')
  link.addEventListener('click', () => void pick(false))
  return {
    legend,
    close,
    pickFolder: () => pick(true),
    handle(event) {
      if (reportShortcut(event, 's')) {
        event.preventDefault()
        if (!event.repeat) {
          void pick(false)
        }
        return true
      }
      return busy
    },
    get editing() {
      return busy
    },
  }
}

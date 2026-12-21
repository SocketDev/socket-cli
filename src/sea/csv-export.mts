import {
  InputRenderable,
  InputRenderableEvents,
  TextRenderable,
} from '@opentui/core'

import { mountLegend } from './screen.mts'
import { reportText } from '../commands/optimize/images/report.mts'
import {
  reportLabels,
  saveDestination,
} from '../commands/optimize/images/view.mts'
import { helpPalette } from '../utils/terminal/help/palette.mts'
import { reportLegend } from '../utils/terminal/help/shortcuts.mts'
import { isMac } from '../utils/terminal/session.mts'

import type { Palette } from './screen.mts'
import type {
  BoxRenderable,
  CliRenderer,
  SelectRenderable,
} from '@opentui/core'

export function mountCsvExport(
  renderer: CliRenderer,
  panel: BoxRenderable,
  list: SelectRenderable,
  save: (file: string) => Promise<string>,
  finish: () => void,
  palette: () => Palette = () => helpPalette[renderer.themeMode ?? 'dark'],
) {
  const ctx = renderer.root.ctx
  const link = new TextRenderable(ctx, {
    content: reportLabels.export,
    fg: palette().shortcut,
    alignSelf: 'flex-start',
    selectable: false,
  })
  const input = new InputRenderable(ctx, {
    visible: false,
    width: '100%',
    maxLength: 4096,
    focusedBackgroundColor: palette().fill,
    focusedTextColor: '#e3e2e5',
    cursorColor: palette().shortcut,
  })
  const status = new TextRenderable(ctx, { visible: false, fg: '#a6bcd0' })
  panel.add(link)
  panel.add(input)
  panel.add(status)
  const legend = mountLegend(
    renderer,
    panel,
    reportLegend('images', isMac),
    palette,
  )
  let saving = false
  const edit = (value: string) => {
    link.visible = false
    input.visible = true
    input.focus()
    input.value = value
    input.cursorOffset = value.length
    status.visible = false
    legend.refresh(reportLegend('save', isMac))
  }
  const close = (message = '') => {
    input.blur()
    input.visible = false
    link.visible = true
    list.focus()
    status.content = message
    status.visible = Boolean(message)
    legend.refresh(reportLegend('images', isMac))
  }
  let hovering = false
  link.onMouseOver = () => {
    hovering = true
    link.fg = palette().accent
  }
  link.onMouseOut = () => {
    hovering = false
    link.fg = palette().shortcut
  }
  link.onMouseDown = event => {
    if (event.button === 0) {
      edit(':save ')
    }
  }
  renderer.keyInput.on('keypress', key => {
    if (key.ctrl || key.meta) {
      return
    }
    if (saving) {
      key.preventDefault()
      return
    }
    if (input.visible) {
      if (key.name === 'escape') {
        key.preventDefault()
        close()
        legend.press('escape')
      } else if (key.name === 'return' || key.name === 'enter') {
        legend.press('enter')
      }
    } else if (key.sequence === ':' || key.name === ':') {
      key.preventDefault()
      edit(':')
    } else if (key.name === 'escape' || key.name === 'q') {
      key.preventDefault()
      finish()
    }
  })
  input.on(InputRenderableEvents.ENTER, async (value: string) => {
    if (saving) {
      return
    }
    saving = true
    try {
      const saved = await save(saveDestination(value))
      if (!renderer.isDestroyed) {
        close('Saved ' + reportText(saved))
      }
    } catch (error) {
      if (!renderer.isDestroyed) {
        status.visible = true
        status.content = reportText(
          error instanceof Error ? error.message : String(error),
        )
      }
    } finally {
      saving = false
    }
  })
  return {
    press: legend.press,
    refresh() {
      input.focusedBackgroundColor = palette().fill
      link.fg = hovering ? palette().accent : palette().shortcut
      legend.refresh()
    },
  }
}

import {
  BoxRenderable,
  InputRenderable,
  InputRenderableEvents,
  TextAttributes,
  TextRenderable,
} from '@opentui/core'

import {
  linkModifier,
  linkModifierKey,
  watchModifier,
} from './help/modifiers.mts'
import { mountLegend } from './screen.mts'
import { helpPalette } from '../utils/terminal/help/palette.mts'
import { reportLegend } from '../utils/terminal/help/shortcuts.mts'
import {
  reportLabels,
  saveDestination,
} from '../utils/terminal/report-actions.mts'
import { reportText } from '../utils/terminal/report-csv.mts'
import { isMac, isSshSession } from '../utils/terminal/session.mts'

import type { Palette } from './screen.mts'
import type { LegendGroup } from '../utils/terminal/help/shortcuts.mts'
import type { CliRenderer, Renderable } from '@opentui/core'

export function mountCsvExport(
  renderer: CliRenderer,
  panel: BoxRenderable,
  target: Pick<Renderable, 'focus'>,
  save: (file: string) => Promise<string>,
  finish: () => void,
  palette: () => Palette = () => helpPalette[renderer.themeMode ?? 'dark'],
  groups: () => LegendGroup[] = () => reportLegend('images', isMac),
  back?: () => boolean,
) {
  const ctx = renderer.root.ctx
  const link = new TextRenderable(ctx, {
    content: reportLabels.export,
    fg: palette().shortcut,
    marginLeft: 'auto',
    selectable: false,
    flexShrink: 0,
  })
  const input = new InputRenderable(ctx, {
    visible: false,
    width: '100%',
    flexShrink: 0,
    maxLength: 4096,
    focusedBackgroundColor: palette().fill,
    focusedTextColor: '#e3e2e5',
    cursorColor: palette().shortcut,
  })
  const status = new TextRenderable(ctx, {
    visible: false,
    fg: '#a6bcd0',
    flexShrink: 0,
  })
  const footer = new BoxRenderable(ctx, {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    flexShrink: 0,
    columnGap: 2,
  })
  panel.add(input)
  panel.add(status)
  panel.add(footer)
  const legend = mountLegend(renderer, footer, groups(), palette)
  footer.add(link)
  let saving = false
  const edit = (value: string) => {
    leave()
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
    target.focus()
    status.content = message
    status.visible = Boolean(message)
    legend.refresh(groups())
  }
  let hovering = false
  let active = false
  const paintLink = () => {
    link.fg = active ? palette().accent : palette().shortcut
    link.attributes = active ? TextAttributes.UNDERLINE : 0
  }
  const setActive = (next: boolean) => {
    if (active !== next) {
      active = next
      paintLink()
      renderer.setMousePointer(active ? 'pointer' : 'default')
    }
  }
  const modifier =
    isMac && !isSshSession(process.env)
      ? watchModifier(next => setActive(hovering && next))
      : undefined
  const leave = () => {
    hovering = false
    modifier?.stop()
    setActive(false)
  }
  renderer.on('blur', leave)
  renderer.once('destroy', () => modifier?.stop())
  renderer.keyInput.on('keyrelease', key => {
    if (linkModifierKey(key.name)) {
      modifier?.reported()
      setActive(false)
    }
  })
  link.onMouseOver = link.onMouseMove = event => {
    hovering = true
    modifier?.start()
    setActive(linkModifier(event))
  }
  link.onMouseOut = leave
  link.onMouseDown = event => {
    if (event.button === 0 && linkModifier(event)) {
      edit(':save ')
    }
  }
  renderer.keyInput.on('keypress', key => {
    if (linkModifierKey(key.name)) {
      modifier?.reported()
      setActive(hovering)
    }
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
      if (key.name !== 'escape' || !back?.()) {
        finish()
      }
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
      paintLink()
      legend.refresh(input.visible ? reportLegend('save', isMac) : groups())
    },
  }
}

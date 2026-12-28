import { BoxRenderable, TextRenderable, t, underline } from '@opentui/core'

import { writeLinkFrame } from './help/frame.mts'
import { reportShortcut } from './help/modifiers.mts'
import { pickDestination } from './save-picker.mts'
import { mountLegend } from './screen.mts'
import { helpPalette, terminalColors } from '../utils/terminal/help/palette.mts'
import {
  csvHint,
  csvName,
  reportLabels,
  saveIcon,
} from '../utils/terminal/report-actions.mts'
import { reportText } from '../utils/terminal/report-csv.mts'
import { isMac } from '../utils/terminal/session.mts'

import type { Palette } from './screen.mts'
import type { LegendGroup } from '../utils/terminal/help/shortcuts.mts'
import type { CliRenderer } from '@opentui/core'

export type CsvWriter = (file: string) => Promise<string>
export type CsvExport = { report?: string; save: CsvWriter; finish: () => void }

export function mountReportFooter(
  renderer: CliRenderer,
  panel: BoxRenderable,
  csv: CsvExport | undefined,
  {
    action,
    back,
    focus,
    groups,
    onPress,
    palette = () => helpPalette[renderer.themeMode ?? 'dark'],
  }: {
    action?: { link: TextRenderable; enabled: boolean } | undefined
    focus?: () => void
    back?: () => boolean
    palette?: () => Palette
    onPress?: ((key: string) => void) | undefined
    groups: () => LegendGroup[]
  },
) {
  if (!csv) {
    return mountLegend(renderer, panel, groups(), palette, undefined, onPress)
  }
  const { finish, save } = csv
  const ctx = renderer.root.ctx
  const link = new TextRenderable(ctx, {
    content: t`${underline(reportLabels.export)} ${saveIcon}`,
    fg: terminalColors.text,
    selectable: false,
    flexShrink: 0,
  })
  // Float the hint above the link so hovering never moves the report.
  const tip = new TextRenderable(ctx, {
    position: 'absolute',
    right: 0,
    bottom: '100%',
    zIndex: 1,
    visible: false,
    selectable: false,
    content: csvHint(isMac),
    fg: terminalColors.text,
    bg: palette().hover,
    maxWidth: '100%',
  })
  const status = new TextRenderable(ctx, {
    visible: false,
    fg: terminalColors.hint,
    flexShrink: 0,
  })
  panel.add(status)
  const links = new BoxRenderable(ctx, {
    flexDirection: 'row',
    marginLeft: 'auto',
    columnGap: 2,
    flexShrink: 0,
  })
  if (action) {
    links.add(action.link)
  }
  links.add(link)
  const legend = mountLegend(renderer, panel, groups(), palette, links, onPress)
  legend.row.add(tip)
  let saving = false
  async function edit() {
    if (saving) {
      return
    }
    saving = true
    leave()
    status.visible = false
    try {
      const file = await pickDestination(
        renderer,
        csvName(csv?.report ?? 'report'),
      )
      if (!file || renderer.isDestroyed) {
        return
      }
      const saved = await save(file)
      if (!renderer.isDestroyed) {
        status.content = 'Saved ' + reportText(saved)
        status.visible = true
      }
    } catch (error) {
      if (!renderer.isDestroyed) {
        status.content = reportText(
          error instanceof Error ? error.message : String(error),
        )
        status.visible = true
      }
    } finally {
      saving = false
      if (!renderer.isDestroyed) {
        focus?.()
      }
    }
  }
  let hovered: TextRenderable | undefined
  function enabled(node: TextRenderable) {
    return node === link || action?.enabled
  }
  function hover(next?: TextRenderable) {
    if (hovered === next) {
      return
    }
    if (hovered && enabled(hovered)) {
      hovered.fg = terminalColors.text
    }
    hovered = next
    tip.visible = hovered === link
    if (hovered) {
      hovered.fg = palette().shortcut
    }
    renderer.setMousePointer(hovered ? 'pointer' : 'default')
  }
  const leave = () => hover()
  renderer.on('blur', leave)
  renderer.on('resize', leave)
  renderer.once('destroy', () => {
    renderer.off('resize', leave)
    renderer.off('blur', leave)
  })
  renderer.on('frame', () => {
    if (hovered && (!hovered.visible || !enabled(hovered))) {
      leave()
    }
    if (hovered && links.visible && panel.visible && hovered.height === 1) {
      writeLinkFrame(
        renderer,
        hovered.x,
        hovered.y,
        hovered === link ? reportLabels.export : hovered.plainText,
      )
    }
  })
  link.onMouseOver = link.onMouseMove = () => hover(link)
  link.onMouseOut = leave
  if (action) {
    action.link.onMouseOver = action.link.onMouseMove = () =>
      hover(action.enabled ? action.link : undefined)
    action.link.onMouseOut = leave
  }
  link.onMouseDown = event => {
    if (event.button === 0) {
      event.preventDefault()
      void edit()
    }
  }
  renderer.keyInput.on('keypress', key => {
    if (reportShortcut(key, 's')) {
      key.preventDefault()
      if (!key.repeated) {
        void edit()
      }
      return
    }
    if (key.ctrl || key.meta || key.super || key.hyper) {
      return
    }
    if (saving) {
      key.preventDefault()
      return
    }
    if (key.name === 'escape' || key.name === 'q') {
      key.preventDefault()
      if (key.name !== 'escape' || !back?.()) {
        finish()
      }
    }
  })
  return {
    exportLink: link,
    edit,
    press: legend.press,
    refresh() {
      tip.bg = palette().hover
      legend.refresh(groups())
    },
  }
}

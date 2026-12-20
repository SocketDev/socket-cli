import { stripVTControlCharacters } from 'node:util'

import {
  BoxRenderable,
  ScrollBoxRenderable,
  TextRenderable,
} from '@opentui/core'

import { commandList, paintHelpRow } from './commands.mts'
import { writeHelpFrame } from './frame.mts'
import { helpPalette } from '../../utils/terminal/help/palette.mts'
import { headerLayout } from '../../utils/terminal/help/resize.mts'
import { helpLegend } from '../../utils/terminal/help/shortcuts.mts'
import { isMac } from '../../utils/terminal/session.mts'
import { mountLegend, terminalScrollOptions, watchTheme } from '../screen.mts'

import type { SystemAppearanceReader } from '../../utils/terminal/appearance.mts'
import type { getHelpLogo } from '../../utils/terminal/header/render.mts'
import type { HelpSection } from '../../utils/terminal/help/commands.mts'
import type { CliRenderer } from '@opentui/core'

type Theme = keyof typeof helpPalette

export function mountHelp(
  renderer: CliRenderer,
  panel: BoxRenderable,
  sections: readonly HelpSection[],
  finish: () => void,
  appearance?: Theme,
  bars?: ReturnType<typeof getHelpLogo>,
  animate = false,
  readAppearance?: SystemAppearanceReader,
  pointerEdge?: () => number,
) {
  let { padding } = headerLayout(renderer.width, renderer.height)
  const scroll = new ScrollBoxRenderable(renderer.root.ctx, {
    flexGrow: 1,
    minHeight: 0,
    ...terminalScrollOptions,
  })
  panel.add(scroll)
  let selected = 0
  let hovered = -1
  let colors = helpPalette[appearance ?? renderer.themeMode ?? 'dark']

  const items = sections.map(({ commands, lines, title }, index) => {
    const row = new BoxRenderable(renderer.root.ctx, {
      width: '100%',
      flexShrink: 0,
      borderStyle: 'rounded',
    })
    const heading = new TextRenderable(renderer.root.ctx, {
      selectable: false,
    })
    row.add(heading)
    scroll.add(row)
    const list = commands
      ? commandList(
          renderer,
          scroll,
          commands,
          row,
          () => colors,
          Boolean(bars),
        )
      : undefined
    const body =
      list?.body ??
      new TextRenderable(renderer.root.ctx, {
        content: stripVTControlCharacters(lines.join('\n')).trimEnd(),
        fg: '#f2f7ff',
        selectable: false,
        flexShrink: 0,
      })
    body.visible = index === selected
    scroll.add(body)
    return { body, heading, list, row, title }
  })
  function update(index: number) {
    const { body, heading, list, row, title } = items[index]!
    const active = index === selected
    const bordered = !bars && active && renderer.height >= 14
    // OpenTUI enables all four borders when assigning a border color.
    if (bordered) {
      row.borderColor = colors.border
    }
    row.border = bordered
    body.marginBottom = bars && list ? 0 : padding
    row.marginTop = bars && index === 0 ? 1 : 0
    row.marginBottom = bars ? 1 : active ? 0 : padding
    heading.content = `${bordered ? ' ' : '  '}${active ? '▼' : '▶'} ${title}`
    paintHelpRow(row, heading, colors, active, hovered === index)
  }
  function select(index: number) {
    const previous = selected
    const hover = hovered
    hovered = -1
    selected = Math.max(0, Math.min(index, items.length - 1))
    if (hover >= 0 && hover !== previous && hover !== selected) {
      update(hover)
    }
    if (previous !== selected) {
      items[previous]!.list?.reset()
      items[previous]!.body.visible = false
      items[selected]!.body.visible = true
      update(previous)
      update(selected)
    }
    scroll.scrollChildIntoView(items[selected]!.row.id)
  }
  items.forEach((_item, index) => update(index))
  // Each rounded edge fills half a cell. When two rows share that cell,
  // prefer the row the pointer is entering. Keep it on horizontal moves.
  let lastY = -1
  let direction = 1
  function hit(x: number, y: number) {
    if (y !== lastY) {
      direction = y > lastY ? 1 : -1
      lastY = y
    }
    const list = items[selected]!.list
    function at(line: number) {
      const contains = (row: BoxRenderable) =>
        x >= row.x &&
        x < row.x + row.width &&
        line >= row.y &&
        line < row.y + row.height
      const command = list?.headings.findIndex(contains) ?? -1
      if (command >= 0) {
        return { command, group: -1 }
      }
      const group = items.findIndex(item => contains(item.row))
      return group >= 0 ? { command: -1, group } : undefined
    }
    const direct = at(y)
    if (direct || !bars) {
      return direct
    }
    const edge = pointerEdge?.()
    return edge ? at(y + edge) : (at(y + direction) ?? at(y - direction))
  }
  function setHover(group = -1, command = -1) {
    items[selected]!.list?.setHover(command)
    if (group !== hovered) {
      const old = hovered
      hovered = group
      if (old >= 0) {
        update(old)
      }
      if (group >= 0) {
        update(group)
      }
    }
  }
  // Layout changes can send "over" under a stationary pointer. Only real
  // movement should take over from keyboard navigation.
  scroll.onMouseMove = ({ x, y }) => {
    const target = hit(x, y)
    setHover(target?.group, target?.command)
  }
  scroll.onMouseOut = ({ x, y }) => {
    if (
      x < scroll.x ||
      x >= scroll.x + scroll.width ||
      y < scroll.y ||
      y >= scroll.y + scroll.height
    ) {
      setHover()
    }
  }
  scroll.onMouseDown = ({ button, x, y }) => {
    if (button !== 0) {
      return
    }
    const target = hit(x, y)
    if (!target) {
      return
    }
    if (target.group >= 0) {
      select(target.group)
    } else {
      items[selected]!.list?.activate(target.command)
    }
  }
  if (bars) {
    // Clip the rounded edges at the scrollbox so they cannot cover the footer or header.
    function draw(
      bar: NonNullable<typeof bars>['selection'],
      row?: BoxRenderable,
      fill?: string,
      border?: string,
    ) {
      if (!row) {
        return bar(0, 0, 0, fill, border, repaint)
      }
      const y = row.y - 1
      const top = Math.max(y, scroll.y)
      const bottom = Math.min(y + row.height + 2, scroll.y + scroll.height)
      if (bottom <= top) {
        return bar(0, 0, 0, fill, border, repaint)
      }
      return bar(row.x, top, row.width, fill, border, repaint, {
        lines: row.height,
        offset: top - y,
        rows: bottom - top,
      })
    }
    let repaint = true
    const invalidate = () => {
      repaint = true
    }
    renderer.on('capabilities', invalidate)
    renderer.on('resize', invalidate)
    renderer.on('focus', invalidate)
    renderer.on('frame', () => {
      if (!panel.visible || panel.parent?.visible === false) {
        return
      }
      const { list, row } = items[selected]!
      const hover = hovered !== selected ? items[hovered]?.row : undefined
      const focus = list?.focusedRow
      const over = list?.hoveredRow
      const open = list?.openRow
      const output =
        draw(bars.selection, row, colors.fill, colors.border) +
        draw(bars.hover, hover, colors.hover) +
        draw(bars.commandOpen, open, colors.fill) +
        draw(
          bars.commandHover,
          over !== focus && over !== open ? over : undefined,
          colors.hover,
        ) +
        draw(
          bars.commandFocus,
          focus === open ? undefined : focus,
          focus === over ? colors.hover : undefined,
          colors.shortcut,
        )
      repaint = false
      if (output) {
        writeHelpFrame(renderer, output)
      }
    })
    if (!animate) {
      renderer.once('destroy', bars.clear)
    }
  }
  const groups = helpLegend(
    isMac,
    sections.some(section => section.commands),
  )
  renderer.on('resize', () => {
    padding = headerLayout(renderer.width, renderer.height).padding
    for (const [index, item] of items.entries()) {
      item.list?.resize()
      update(index)
    }
  })
  const feedback = mountLegend(renderer, panel, groups, () => colors)
  renderer.keyInput.on('keypress', key => {
    const name = key.name === 'return' ? 'enter' : key.name
    if (!items[selected]!.list?.handle(name)) {
      switch (name) {
        case 'escape':
          finish()
          return
        case 'up':
        case 'down':
          select(selected + (name === 'up' ? -1 : 1))
          break
        case 'pageup':
        case 'pagedown':
          scroll.scrollBy(name === 'pageup' ? -1 : 1, 'viewport')
          break
        default:
          return
      }
    }
    feedback.press(name)
    key.preventDefault()
  })
  function updatePalette(theme: Theme) {
    const next = helpPalette[theme]
    if (colors === next) {
      return
    }
    colors = next
    for (const item of items) {
      item.list?.paint()
    }
    items.forEach((_item, index) => update(index))
    feedback.refresh()
  }
  watchTheme(renderer, updatePalette, { appearance, readAppearance })
}

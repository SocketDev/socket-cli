import { stripVTControlCharacters } from 'node:util'

import {
  BoxRenderable,
  ScrollBoxRenderable,
  TextRenderable,
} from '@opentui/core'

import { commandList, paintHelpRow } from './commands.mts'
import { writeHelpFrame } from './frame.mts'
import { deprecatedSection } from '../../utils/terminal/help/commands.mts'
import {
  deprecatedSelection,
  helpPalette,
  helpRowStyles,
  terminalColors,
} from '../../utils/terminal/help/palette.mts'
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
  let focused = 0
  let hovered = -1
  let colors = helpPalette[appearance ?? renderer.themeMode ?? 'dark']

  let styles = helpRowStyles(colors)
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
    const selection =
      title === deprecatedSection ? deprecatedSelection : undefined
    const list = commands
      ? commandList(
          renderer,
          scroll,
          commands,
          row,
          () => colors,
          Boolean(bars),
          selection,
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
    return { body, heading, list, row, selection, title }
  })
  function update(index: number) {
    const {
      body,
      heading,
      list,
      row,
      selection = colors,
      title,
    } = items[index]!
    const active = index === selected
    const bordered = !bars && active && renderer.height >= 14
    // OpenTUI enables all four borders when assigning a border color.
    if (bordered) {
      row.borderColor = selection.border
    }
    row.border = bordered
    body.marginBottom = bars && list ? 0 : padding
    row.marginTop = bars && index === 0 ? 1 : 0
    row.marginBottom = bars ? 1 : active ? 0 : padding
    heading.content = `${bordered ? ' ' : '  '}${active ? '▼' : '▶'} ${title}`
    paintHelpRow(
      row,
      heading,
      colors,
      active ? selection : undefined,
      hovered === index || focused === index,
      title === deprecatedSection ? terminalColors.label : terminalColors.ink,
    )
  }
  // Moving the cursor must not collapse a section or rebuild its commands.
  function focus(index: number) {
    const previous = focused
    focused = Math.max(0, Math.min(index, items.length - 1))
    if (focused !== previous) {
      if (previous !== selected) {
        update(previous)
      }
      if (focused !== selected) {
        update(focused)
      }
    }
    scroll.scrollChildIntoView(items[focused]!.row.id)
  }
  function select(index: number) {
    const previous = selected
    const cursor = focused
    setHover()
    selected = focused = index
    if (cursor !== selected && cursor !== previous) {
      update(cursor)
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
      if (target.group === selected) {
        items[selected]!.list?.blur()
      }
      select(target.group)
    } else {
      if (focused !== selected) {
        focus(selected)
      }
      items[selected]!.list?.activate(target.command)
    }
  }
  if (bars) {
    // Clip the rounded edges at the scrollbox so they cannot cover the footer or header.
    function draw(
      bar: NonNullable<typeof bars>['selection'],
      row: BoxRenderable | undefined,
      [fill, border]: readonly [string | undefined, string?],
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
      const { list, row, selection } = items[selected]!
      const cursor = focused !== selected ? items[focused]?.row : undefined
      const hover =
        hovered !== selected && hovered !== focused
          ? items[hovered]?.row
          : undefined
      const focus = cursor ?? list?.focusedRow
      const over = list?.hoveredRow
      const open = list?.openRow
      const output =
        draw(
          bars.selection,
          row,
          selection ? styles.deprecated : styles.selected,
        ) +
        draw(bars.hover, hover, styles.hover) +
        draw(
          bars.commandOpen,
          open,
          selection ? styles.deprecatedOpen : styles.open,
        ) +
        draw(
          bars.commandHover,
          over !== focus && over !== open ? over : undefined,
          styles.hover,
        ) +
        draw(
          bars.commandFocus,
          focus === open ? undefined : focus,
          cursor || focus === over ? styles.hoverFocus : styles.focus,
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
    if (name === 'up' || name === 'down') {
      setHover()
    }
    if (focused !== selected || !items[selected]!.list?.handle(name)) {
      switch (name) {
        case 'escape':
          finish()
          return
        case 'up':
        case 'down':
          focus(focused + (name === 'up' ? -1 : 1))
          break
        case 'enter':
        case 'space':
        case 'right':
          select(focused)
          if (name === 'right') {
            items[selected]!.list?.handle(name)
          }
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
    styles = helpRowStyles(colors)
    for (const item of items) {
      item.list?.paint()
    }
    items.forEach((_item, index) => update(index))
    feedback.refresh()
  }
  watchTheme(renderer, updatePalette, { appearance, readAppearance })
}

import { BoxRenderable, RGBA, StyledText, TextRenderable } from '@opentui/core'

import {
  commandColumns,
  commandDetailGuide,
  commandDetailLayout,
  commandStackWidth,
} from '../../utils/terminal/help/commands.mts'
import { terminalColors } from '../../utils/terminal/help/palette.mts'

import type { CommandRows } from '../../utils/terminal/help/commands.mts'
import type { Palette } from '../screen.mts'
import type { CliRenderer, ScrollBoxRenderable } from '@opentui/core'

type Selection = { accent: string; fill: string }
type DetailRow = ReturnType<typeof commandDetailLayout>['rows'][number]

export function paintHelpRow(
  row: BoxRenderable,
  label: TextRenderable,
  colors: Palette,
  selection: Selection | undefined,
  hovered: boolean,
  idleColor: string = terminalColors.ink,
) {
  label.fg = selection?.accent ?? (hovered ? colors.shortcut : idleColor)
  row.backgroundColor =
    selection?.fill ?? (hovered ? colors.hover : 'transparent')
}

export function commandList(
  renderer: CliRenderer,
  scroll: ScrollBoxRenderable,
  commands: CommandRows,
  heading: BoxRenderable,
  palette: () => Palette,
  graphic: boolean,
  selection?: Selection,
) {
  const ctx = renderer.root.ctx
  const body = new BoxRenderable(ctx, { flexShrink: 0, paddingLeft: 2 })
  let focused = -1
  let expanded = -1
  let hover = -1
  const headings: BoxRenderable[] = []
  const detailInset = 4
  const detailPaddingLeft = 1
  const detailPaddingRight = 2
  const leaderColor = RGBA.fromHex(commandDetailGuide)
  function detailLabel({ label, leader }: DetailRow) {
    return new StyledText([
      { __isChunk: true, text: label + ' ', attributes: 0 },
      {
        __isChunk: true,
        text: leader,
        fg: leaderColor,
        attributes: 0,
      },
    ])
  }
  const direction = (detail?: DetailRow) =>
    renderer.width <= commandStackWidth || detail?.stacked ? 'column' : 'row'
  function pair(
    parent: BoxRenderable,
    description: string,
    detail?: DetailRow,
    columns = commandColumns + 2,
  ) {
    const layout = direction(detail)
    const row = new BoxRenderable(ctx, {
      flexDirection: layout,
      flexShrink: 0,
    })
    const name = new TextRenderable(ctx, {
      content: detail?.label ?? '',
      ...(detail && { fg: terminalColors.text }),
      width: detail && layout === 'column' ? '100%' : columns,
      maxWidth: '100%',
      selectable: false,
      flexShrink: 0,
    })
    const text = new TextRenderable(ctx, {
      content: description,
      fg: terminalColors.description,
      selectable: false,
      wrapMode: 'word',
      flexShrink: 1,
    })
    row.add(name)
    row.add(text)
    if (detail && layout === 'row') {
      name.content = detailLabel(detail)
    }
    parent.add(row)
    return { row, name }
  }
  const entries = Object.entries(commands).map(([command, description]) => {
    const { name, row } = pair(body, description)
    headings.push(row)
    const detailCells: Array<ReturnType<typeof pair>> = []
    row.borderStyle = 'rounded'
    row.marginBottom = graphic ? 1 : 0
    name.content = `▶ socket ${command}`
    const details = new BoxRenderable(ctx, {
      visible: false,
      flexShrink: 0,
      marginLeft: detailInset,
      marginBottom: 2,
      paddingLeft: detailPaddingLeft,
      paddingRight: detailPaddingRight,
      rowGap: 1,
      border: ['left'],
      borderStyle: 'single',
      borderColor: commandDetailGuide,
    })
    body.add(details)
    return { command, row, name, details, detailCells }
  })
  function paintRow(index: number) {
    const entry = entries[index]
    if (!entry) {
      return
    }
    const { name, row } = entry
    const colors = palette()
    const open = expanded === index
    const bordered = focused === index && !open && !graphic
    const hovered = hover === index
    // Reserve the border cells on every command so focus never shifts text.
    if (bordered) {
      row.borderColor = colors.shortcut
    }
    row.border = bordered
    row.paddingX = bordered ? 1 : 2
    row.paddingY = graphic || bordered ? 0 : 1
    paintHelpRow(
      row,
      name,
      colors,
      open ? (selection ?? colors) : undefined,
      hovered,
    )
  }
  function paint() {
    for (let i = 0; i < entries.length; i++) {
      paintRow(i)
    }
  }
  function setHover(index: number) {
    if (hover !== index) {
      const previous = hover
      hover = index
      paintRow(previous)
      paintRow(hover)
    }
  }
  function setFocus(index: number) {
    const previous = focused
    focused = Math.min(index, entries.length - 1)
    setHover(-1)
    if (previous !== focused) {
      paintRow(previous)
      paintRow(focused)
    }
  }
  function focus(index: number) {
    setFocus(index)
    scroll.scrollChildIntoView(entries[focused]?.row ?? heading)
  }
  function toggle(open = expanded !== focused) {
    const previous = expanded
    expanded = open ? focused : -1
    const old = entries[previous]
    if (old && expanded !== previous) {
      old.details.visible = false
      old.name.content = `▶ socket ${old.command}`
      paintRow(previous)
    }
    // Closing the old details can move the new heading by a full page.
    const current = entries[focused]
    if (current) {
      scroll.scrollChildIntoView(current.row)
    }
    const entry = entries[expanded]
    if (entry) {
      if (previous !== expanded) {
        entry.name.content = `▼ socket ${entry.command}`
        paintRow(expanded)
      }
      // Build option rows only for commands the user has opened.
      if (entry.detailCells.length === 0) {
        const { columns, rows } = commandDetailLayout(entry.command)
        for (const detail of rows) {
          const cell = pair(entry.details, detail.description, detail, columns)
          cell.row.marginTop = detail.startsFlags ? 1 : 0
          entry.detailCells.push(cell)
        }
      }
      entry.details.visible = true
      scroll.afterLayout(() => {
        if (!entry.details.visible) {
          return
        }
        layoutDetails(entry)
        scroll.afterLayout(() => revealDetails(entry))
      })
    }
  }
  function revealDetails(entry: (typeof entries)[number]) {
    // A later key can move focus while the detail rows are being laid out.
    if (!entry.details.visible || entries[focused] !== entry) {
      return
    }
    // Include the gap below graphical headings when checking what fits.
    const height = entry.details.y + entry.details.height - entry.row.y
    if (height > scroll.viewport.height) {
      scroll.scrollChildIntoView(entry.row, { align: 'start' })
    } else {
      scroll.scrollChildIntoView(entry.details)
    }
  }
  function handle(key: string) {
    if (key === 'right') {
      if (focused < 0) {
        focus(0)
      } else {
        toggle(true)
      }
    } else if (focused < 0) {
      return false
    } else if (key === 'left' || key === 'escape') {
      if (expanded === focused) {
        toggle(false)
      } else {
        focus(-1)
      }
    } else if (key === 'up' || key === 'down') {
      focus(focused + (key === 'up' ? -1 : 1))
    } else if (key === 'enter' || key === 'space') {
      toggle()
    } else {
      return false
    }
    return true
  }
  function layoutDetails(entry: (typeof entries)[number]) {
    const width =
      entry.details.width - detailPaddingLeft - detailPaddingRight - 1
    const { columns, rows } = commandDetailLayout(entry.command, width)
    for (const [index, detail] of rows.entries()) {
      const { name, row } = entry.detailCells[index]!
      const layout = direction(detail)
      row.flexDirection = layout
      name.width = layout === 'row' ? columns : '100%'
      name.content = layout === 'row' ? detailLabel(detail) : detail.label
    }
  }
  function resize() {
    for (const row of headings) {
      row.flexDirection = direction()
    }
    const entry = entries[expanded]
    if (entry) {
      scroll.afterLayout(() => {
        if (entry.details.visible) {
          layoutDetails(entry)
        }
      })
    }
  }
  function reset() {
    setFocus(-1)
    toggle(false)
  }
  paint()
  return {
    body,
    headings,
    setHover,
    blur() {
      setFocus(-1)
    },
    activate(index: number) {
      focus(index)
      toggle()
    },
    handle,
    paint,
    reset,
    resize,
    get focusedRow() {
      return entries[focused]?.row
    },
    get hoveredRow() {
      return entries[hover]?.row
    },
    get openRow() {
      return entries[expanded]?.row
    },
  }
}

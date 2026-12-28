import { BoxRenderable, TextRenderable, bold, fg, t } from '@opentui/core'

import {
  choiceButtonCells,
  choiceMarker,
  moveChoice,
} from '../utils/terminal/choices.mts'
import { terminalColors } from '../utils/terminal/help/palette.mts'

import type { Palette } from './screen.mts'
import type { StartChoice } from '../utils/terminal/choices.mts'
import type { CliRenderer, ScrollBoxRenderable } from '@opentui/core'

export function mountAction(
  renderer: CliRenderer,
  label: string,
  palette: () => Palette,
  confirm: () => void,
) {
  const ctx = renderer.root.ctx
  const box = new BoxRenderable(ctx, {
    alignSelf: 'flex-start',
    border: true,
    borderStyle: 'rounded',
    flexShrink: 0,
    paddingX: 1,
    marginTop: 1,
    maxWidth: '100%',
    minWidth: choiceButtonCells,
    alignItems: 'center',
  })
  const text = new TextRenderable(ctx, { content: label, selectable: false })
  box.add(text)
  let over = false
  let pressed = false
  function paint() {
    const colors = palette()
    text.fg = pressed
      ? colors.accent
      : over
        ? colors.shortcut
        : terminalColors.text
    box.borderColor = pressed
      ? colors.border
      : over
        ? colors.shortcut
        : terminalColors.border
    box.backgroundColor = pressed
      ? colors.pressed
      : over
        ? terminalColors.actionHover
        : terminalColors.bg
  }
  box.onMouseOver = box.onMouseMove = event => {
    event.stopPropagation()
    if (!over) {
      over = true
      paint()
    }
  }
  function reset() {
    over = pressed = false
    paint()
  }
  box.onMouseOut = reset
  box.onMouseDown = event => {
    event.stopPropagation()
    pressed = event.button === 0
    paint()
  }
  box.onMouseUp = event => {
    event.stopPropagation()
    const click = pressed && event.button === 0 && inside(box, event.x, event.y)
    pressed = false
    paint()
    if (click) {
      confirm()
    }
  }
  paint()
  return { box, paint, reset }
}

// Captured mouse-up events can land outside the original control.
export function inside(box: BoxRenderable, x: number, y: number) {
  return (
    x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
  )
}

export function mountStartChoices(
  renderer: CliRenderer,
  body: ScrollBoxRenderable,
  choices: readonly StartChoice[],
  action: string,
  palette: () => Palette,
  confirm: (index: number) => void,
  initial = 0,
) {
  const ctx = renderer.root.ctx
  let selected = initial
  let hover = -1
  let pressed = -1
  let locked = false
  const width = Math.max(choiceButtonCells, action.length + 4)
  const rows = choices.map(({ commands, description, label }, index) => {
    const box = new BoxRenderable(ctx, { flexShrink: 0, paddingX: 1 })
    const title = new TextRenderable(ctx, { selectable: false })
    const detail = new TextRenderable(ctx, { selectable: false, marginLeft: 2 })
    const button = mountAction(renderer, action, palette, () => {
      if (!locked && selected === index) {
        confirm(index)
      }
    })
    box.add(title)
    box.add(detail)
    box.add(button.box)
    body.add(box)
    box.onMouseOver = box.onMouseMove = () => {
      if (!locked && hover !== index) {
        hover = index
        paint()
      }
    }
    box.onMouseDown = event => {
      if (!locked && event.button === 0) {
        pressed = index
        paint()
      }
    }
    box.onMouseOut = () => {
      if (pressed !== index && hover !== index) {
        return
      }
      if (pressed === index) {
        pressed = -1
      }
      if (hover === index) {
        hover = -1
      }
      paint()
    }
    box.onMouseUp = event => {
      if (pressed !== index || event.button !== 0 || locked) {
        return
      }
      pressed = -1
      if (inside(box, event.x, event.y)) {
        choose(index)
      } else {
        paint()
      }
    }
    return {
      box,
      title,
      detail,
      label,
      button,
      commands,
      hint: commands?.join(', ') ?? description ?? '',
    }
  })

  function paint() {
    const colors = palette()
    const roomy = renderer.height >= 22
    for (const [
      index,
      { box, button, commands, detail, hint, label, title },
    ] of rows.entries()) {
      const chosen = selected === index
      const down = pressed === index
      const over = hover === index
      const color =
        locked && !chosen
          ? terminalColors.disabled
          : chosen || down
            ? colors.accent
            : over
              ? colors.shortcut
              : terminalColors.text
      const mark = chosen ? (locked ? '✓' : choiceMarker) : ' '
      box.paddingY = roomy && !locked ? 1 : 0
      box.backgroundColor = locked
        ? chosen
          ? terminalColors.bg
          : terminalColors.disabledBg
        : down
          ? colors.pressed
          : chosen
            ? colors.fill
            : over
              ? colors.hover
              : terminalColors.bg
      title.content = t`${fg(color)(mark + ' ' + label)}`
      const ink = locked
        ? chosen
          ? terminalColors.description
          : terminalColors.disabled
        : color
      detail.content = t`${fg(ink)(commands && (!locked || chosen) ? bold(hint) : hint)}`
      button.box.visible = chosen && !locked
      button.box.marginTop = roomy ? 1 : 0
      button.box.marginLeft = Math.max(
        0,
        Math.min(
          renderer.width - width - 10,
          2 + Math.round((label.length - width) / 2),
        ),
      )
      button.paint()
    }
  }
  function resetActions() {
    for (const { button } of rows) {
      button.reset()
    }
  }
  function choose(index: number) {
    resetActions()
    selected = index
    pressed = hover = -1
    paint()
    body.scrollChildIntoView(rows[selected]!.box)
  }
  function resize() {
    resetActions()
    paint()
  }
  renderer.on('resize', resize)
  renderer.once('destroy', () => renderer.off('resize', resize))
  paint()
  return {
    paint,
    get index() {
      return selected
    },
    lock() {
      resetActions()
      locked = true
      pressed = hover = -1
      paint()
    },
    move(direction: number) {
      if (!locked) {
        choose(moveChoice(selected, direction, rows.length))
      }
    },
  }
}

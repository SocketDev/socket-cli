import {
  BoxRenderable,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  link,
  t,
  underline,
} from '@opentui/core'

import { mountLegend, terminalScrollOptions, watchTheme } from './screen.mts'
import { helpPalette, terminalColors } from '../utils/terminal/help/palette.mts'
import { loginLegend } from '../utils/terminal/help/shortcuts.mts'
import {
  loginChoices,
  loginHint,
  loginLabels,
} from '../utils/terminal/login.mts'
import { reportText } from '../utils/terminal/report-csv.mts'
import { isMac } from '../utils/terminal/session.mts'

import type { Appearance } from './screen.mts'
import type { LoginAccess } from '../utils/terminal/login.mts'
import type { CliRenderer } from '@opentui/core'

export type LoginOutcome = { org: string } | { error: string }
export type SignIn = (
  access: LoginAccess,
  signal: AbortSignal,
  showUrl: (url: string) => void,
) => Promise<LoginOutcome>

export function mountLoginPanel(
  renderer: CliRenderer,
  panel: BoxRenderable,
  theme: Appearance,
  signIn: SignIn,
  finish: (result?: LoginOutcome) => void,
) {
  const ctx = renderer.root.ctx
  let colors = helpPalette[theme.appearance ?? renderer.themeMode ?? 'dark']
  const body = new ScrollBoxRenderable(ctx, {
    ...terminalScrollOptions,
    flexGrow: 1,
    minHeight: 0,
  })
  panel.add(body)
  const text = (content = '') => {
    const row = new TextRenderable(ctx, {
      content,
      fg: terminalColors.text,
      flexShrink: 0,
      selectable: false,
    })
    body.add(row)
    return row
  }
  text(loginLabels.question).marginBottom = 1
  let selected = 0
  let hover = -1
  let pressed = -1
  let active = false
  let outcome: LoginOutcome | undefined
  const controller = new AbortController()
  const rows = loginChoices.map(() => text())
  const status = text()
  status.marginTop = 1
  status.visible = false
  const detail = text()
  detail.visible = false
  const button = new BoxRenderable(ctx, {
    alignSelf: 'flex-start',
    flexShrink: 0,
    border: true,
    borderStyle: 'rounded',
    paddingX: 1,
    marginTop: 1,
  })
  const label = new TextRenderable(ctx, {
    content: loginLabels.open,
    selectable: false,
  })
  button.add(label)
  body.add(button)
  const legend = mountLegend(
    renderer,
    panel,
    loginLegend(isMac, 'choose'),
    () => colors,
  )
  function paint() {
    for (const [index, row] of rows.entries()) {
      const choice = loginChoices[index]!
      const chosen = index === selected
      const commands = choice.commands.join(', ')
      if (active) {
        const answer = chosen
          ? fg(colors.accent)('✓ ' + choice.label)
          : fg(terminalColors.disabled)('  ' + choice.label)
        const description = chosen
          ? fg(terminalColors.description)(bold(commands))
          : fg(terminalColors.disabled)(commands)
        row.bg = chosen ? terminalColors.bg : terminalColors.disabledBg
        row.content = t`${answer}\n  ${description}`
        continue
      }
      const over = hover === index
      const down = pressed === index
      const color =
        chosen || down
          ? colors.accent
          : over
            ? colors.shortcut
            : terminalColors.text
      row.bg = down
        ? colors.pressed
        : chosen
          ? colors.fill
          : over
            ? colors.hover
            : terminalColors.bg
      row.content = t`${fg(color)((chosen ? '❯ ' : '  ') + choice.label)}\n  ${fg(color)(bold(commands))}`
    }
    const over = hover === rows.length
    const down = pressed === rows.length
    label.fg = down
      ? colors.accent
      : over
        ? colors.shortcut
        : terminalColors.text
    button.borderColor = down
      ? colors.border
      : over
        ? colors.shortcut
        : terminalColors.border
    button.backgroundColor = down
      ? colors.pressed
      : over
        ? terminalColors.actionHover
        : terminalColors.bg
    if (outcome && 'org' in outcome) {
      status.content = t`${bold('✓ ' + loginLabels.success)}${fg(colors.accent)(bold(reportText(outcome.org)))}${selected === 0 ? fg(terminalColors.description)(loginLabels.read) : '.'}`
    }
  }
  function start() {
    if (active) {
      finish(outcome)
      return
    }
    active = true
    pressed = -1
    hover = -1
    const access = loginChoices[selected]!.value
    legend.refresh(loginLegend(isMac, 'pending'))
    label.content = loginLabels.cancel
    status.visible = true
    status.content = loginLabels.waiting
    paint()
    body.scrollTo({ x: 0, y: body.scrollHeight })
    const { signal } = controller
    void signIn(access, signal, url => {
      if (signal.aborted) {
        return
      }
      status.content = loginLabels.waiting + ' ' + loginLabels.keepOpen
      detail.visible = true
      detail.selectable = true
      detail.content = t`${link(url)(underline(fg(colors.shortcut)(url)))}`
      body.scrollTo({ x: 0, y: body.scrollHeight })
    }).then(
      result => {
        if (signal.aborted) {
          return
        }
        if ('error' in result) {
          finish(result)
          return
        }
        outcome = result
        legend.refresh(loginLegend(isMac, 'done'))
        button.visible = false
        detail.visible = true
        detail.marginTop = 1
        detail.content = new StyledText([
          fg(terminalColors.hint)('ⓘ  '),
          ...loginHint(access).map((part, i) =>
            fg(terminalColors.description)(i % 2 ? bold(part) : part),
          ),
        ])
        paint()
        body.scrollTo({ x: 0, y: body.scrollHeight })
      },
      error => {
        if (!signal.aborted) {
          finish({
            error: error instanceof Error ? error.message : 'Sign-in failed.',
          })
        }
      },
    )
  }
  for (const [index, control] of [...rows, button].entries()) {
    const isAction = control === button
    control.onMouseOver = control.onMouseMove = () => {
      if ((isAction || !active) && hover !== index) {
        hover = index
        paint()
      }
    }
    control.onMouseOut = () => {
      // A new press can arrive before the previous row's mouse-out.
      if (pressed === index) {
        pressed = -1
      }
      if (hover === index) {
        hover = -1
      }
      paint()
    }
    control.onMouseDown = event => {
      if ((isAction || !active) && event.button === 0) {
        pressed = index
        paint()
      }
    }
    control.onMouseUp = event => {
      if (pressed === -1 || event.button !== 0) {
        return
      }
      // OpenTUI can deliver a captured release outside the original control.
      const inside =
        pressed === index &&
        event.x >= control.x &&
        event.x < control.x + control.width &&
        event.y >= control.y &&
        event.y < control.y + control.height
      pressed = -1
      hover = inside ? index : -1
      if (inside && isAction) {
        start()
        return
      }
      if (inside) {
        selected = index
      }
      paint()
    }
  }
  renderer.keyInput.on('keypress', key => {
    if (key.ctrl || key.meta || key.super || key.hyper) {
      return
    }
    if (key.name === 'escape' || key.name === 'q') {
      finish(outcome)
    } else if (key.name === 'return' && !key.repeated && (!active || outcome)) {
      start()
    } else if (!active && (key.name === 'up' || key.name === 'down')) {
      pressed = -1
      hover = -1
      selected =
        (selected + (key.name === 'up' ? -1 : 1) + rows.length) % rows.length
      legend.press(key.name)
      paint()
    }
  })
  renderer.once('destroy', () => controller.abort())
  watchTheme(
    renderer,
    mode => {
      colors = helpPalette[mode]
      legend.refresh()
      paint()
    },
    theme,
  )
  paint()
}

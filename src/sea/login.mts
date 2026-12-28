import {
  type BoxRenderable,
  type CliRenderer,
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
import { mountAction, mountStartChoices } from './start-choices.mts'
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
  let active = false
  let outcome: LoginOutcome | undefined
  const controller = new AbortController()
  const palette = () => colors
  const choices = mountStartChoices(
    renderer,
    body,
    loginChoices,
    loginLabels.open,
    palette,
    start,
  )
  const status = text()
  status.marginTop = 1
  status.visible = false
  const detail = text()
  detail.visible = false
  const cancel = mountAction(renderer, loginLabels.cancel, palette, () =>
    finish(outcome),
  )
  cancel.box.visible = false
  body.add(cancel.box)
  const legend = mountLegend(
    renderer,
    panel,
    loginLegend(isMac, 'choose'),
    palette,
  )
  function paint() {
    choices.paint()
    cancel.paint()
    if (outcome && 'org' in outcome) {
      status.content = t`${bold('✓ ' + loginLabels.success)}${fg(colors.accent)(bold(reportText(outcome.org)))}.`
    }
  }
  function start() {
    if (active) {
      finish(outcome)
      return
    }
    active = true
    choices.lock()
    const access = loginChoices[choices.index]!.value
    legend.refresh(loginLegend(isMac, 'pending'))
    cancel.box.visible = true
    status.visible = true
    status.content = loginLabels.waiting
    body.scrollTo({ x: 0, y: body.scrollHeight })
    void approve(access)
  }
  async function approve(access: LoginAccess) {
    const { signal } = controller
    let result: LoginOutcome
    try {
      result = await signIn(access, signal, url => {
        if (signal.aborted) {
          return
        }
        status.content = loginLabels.waiting + ' ' + loginLabels.keepOpen
        detail.visible = true
        detail.selectable = true
        detail.content = t`${link(url)(underline(fg(colors.shortcut)(url)))}`
        body.scrollTo({ x: 0, y: body.scrollHeight })
      })
    } catch (error) {
      result = {
        error: error instanceof Error ? error.message : 'Sign-in failed.',
      }
    }
    if (signal.aborted) {
      return
    }
    if ('error' in result) {
      finish(result)
      return
    }
    outcome = result
    legend.refresh(loginLegend(isMac, 'done'))
    cancel.box.visible = false
    detail.visible = true
    detail.selectable = false
    detail.marginTop = 1
    detail.content = new StyledText([
      fg(terminalColors.hint)('ⓘ  '),
      ...loginHint(access).map((part, i) =>
        fg(terminalColors.description)(i % 2 ? bold(part) : part),
      ),
    ])
    paint()
    body.scrollTo({ x: 0, y: body.scrollHeight })
  }
  renderer.keyInput.on('keypress', key => {
    if (key.ctrl || key.meta || key.super || key.hyper) {
      return
    }
    if (key.name === 'escape' || key.name === 'q') {
      finish(outcome)
    } else if (
      (key.name === 'return' || key.name === 'enter') &&
      !key.repeated &&
      (!active || outcome)
    ) {
      start()
    } else if (!active && (key.name === 'up' || key.name === 'down')) {
      choices.move(key.name === 'up' ? -1 : 1)
      legend.press(key.name)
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
}

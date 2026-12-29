import { readFile } from 'node:fs/promises'

import {
  bundleHeaderClient,
  commandView,
  previewChoices,
} from './help-preview.mts'
import {
  loginChoices,
  loginLabels,
} from '../../../src/utils/terminal/login.mts'

export async function buildLoginPreview() {
  const [template, css, client, logo] = await Promise.all([
    readFile(new URL('login-preview.html', import.meta.url), 'utf8'),
    readFile(new URL('login-preview.css', import.meta.url), 'utf8'),
    bundleHeaderClient('login-preview.mjs'),
    readFile(
      new URL('../../../assets/socket-combomark-dark.svg', import.meta.url),
      'utf8',
    ),
  ])
  return await commandView({
    body: template
      .replace('LOGIN_QUESTION', loginLabels.question)
      .replace('LOGIN_WAITING', loginLabels.waiting)
      .replace('LOGIN_KEEP_OPEN', loginLabels.keepOpen)
      .replace('LOGIN_OPEN', loginLabels.open)
      .replace('LOGIN_CANCEL', loginLabels.cancel)
      .replace('LOGIN_CHOICES', () =>
        previewChoices('login-question', loginChoices, true),
      )
      .replace('SOCKET_LOGO', () => logo.replaceAll('#f7f3ef', 'currentColor')),
    css,
    client,
    command: 'socket login',
    label: loginLabels.title,
    report: 'login',
    title: loginLabels.title,
  })
}

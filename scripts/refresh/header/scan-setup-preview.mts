import { readFile } from 'node:fs/promises'

import {
  bundleHeaderClient,
  commandView,
  escapeText,
  previewChoices,
} from './help-preview.mts'
import {
  setupIntro,
  setupSteps,
  setupTitle,
} from '../../../src/utils/terminal/scan-setup.mts'

import type {
  SetupKey,
  SetupStep,
} from '../../../src/utils/terminal/scan-setup.mts'

const sample: Partial<Record<SetupKey, string>> = {
  repo: 'demo-app',
  workspace: 'acme-corp',
  branch: 'main',
  githubApiUrl: 'https://api.github.com',
}

function renderHint(hint: string) {
  const text = escapeText(hint).replace(/`([^`]+)`/gu, '<code>$1</code>')
  return `<p class="native-only setup-hint">${text}</p>`
}

function renderStep({ choices, hint, key, npm, question }: SetupStep) {
  const initial = sample[key]
  if (key === 'review') {
    hint = 'This preview won’t write a file or run a scan.'
  }
  const id = 'setup-' + key
  const note = hint ? renderHint(hint) : ''
  const control = choices
    ? previewChoices(id, choices, key === 'command')
    : `<input aria-labelledby="${id}" autocomplete="off" spellcheck="false" value="${escapeText(initial ?? '')}">`
  return `<section data-step="${key}"${key === 'command' ? ' class="preview-start"' : ''} hidden>
    <p id="${id}" class="setup-question preview-question"><span class="native-only">${escapeText(question)}</span><span class="npm-only">${escapeText(npm.replace('{path}', '~/socket.json'))}</span>${choices ? '<span class="npm-hint"> (Use arrow keys)</span>' : ''}</p>
    ${choices ? note : ''}
    ${control}
    ${choices ? '' : note}
  </section>`
}

export async function buildScanSetupPreview() {
  const [client, css, template] = await Promise.all([
    bundleHeaderClient('scan-setup-preview.mjs'),
    readFile(new URL('scan-setup-preview.css', import.meta.url), 'utf8'),
    readFile(new URL('scan-setup-preview.html', import.meta.url), 'utf8'),
  ])
  return await commandView({
    client,
    css,
    body: template
      .replace('SETUP_INTRO', () => escapeText(setupIntro.join('\n')))
      .replace('SETUP_STEPS', () => setupSteps.map(renderStep).join('')),
    command: 'socket scan setup',
    title: setupTitle,
    report: 'scan-setup',
  })
}

/* global document, window */
import { mountChoiceAction, mountPreviewChoices } from './preview-choices.mjs'
import { mac, mountPreviewLegend } from './preview-legend.mjs'
import { mountCommandPreview } from './preview-size.mjs'
import { choiceMarker } from '../../../src/utils/terminal/choices.mts'
import {
  loginLegend,
  promptLegend,
} from '../../../src/utils/terminal/help/shortcuts.mts'
import {
  loginChoices,
  loginHint,
  loginLabels,
} from '../../../src/utils/terminal/login.mts'

const approval = document.querySelector('#browser-approval')
const organization = approval.querySelector('#approval-org')
const parameters = new URLSearchParams(window.location.hash.slice(1))
// Keep links from the earlier #attempt=…&scope=… preview working.
const scope = parameters.get('scope') ?? parameters.keys().next().value
const attempt = parameters.get('attempt') ?? parameters.get(scope)

function approvalChannel(id) {
  return new BroadcastChannel('socket-cli-login-preview:' + id)
}

function mountApproval(id, permission) {
  document.documentElement.setAttribute('data-login-approval', '')
  const title = document.title
  document.title = 'Authorize Socket CLI · Local preview'
  document.body.append(approval)
  const badge = approval.querySelector('.preview-badge')
  badge.addEventListener('click', () => {
    badge.hidden = true
  })
  for (const part of ['shield', 'bolt']) {
    approval.querySelector('[data-socket-layer="' + part + '"]').id =
      'approval-' + part
  }
  approval.hidden = false
  const readOnly = permission === 'read'
  for (const item of approval.querySelectorAll('[data-read], [data-scan]')) {
    item.hidden = item.hasAttribute('data-read') !== readOnly
  }
  if (readOnly) {
    approval.querySelector('#approval-title').textContent =
      'Authorize third-party app: Socket CLI'
  }
  approval.querySelector('#approval-client').textContent = readOnly
    ? 'preview-dynamic-client'
    : 'socket-cli-scan'
  const allow = approval.querySelector('#approval-allow')
  function finish(approved) {
    const org = approved ? organization.value : null
    const channel = approvalChannel(id)
    channel.postMessage(org)
    channel.close()
    if (window.opener && !window.opener.closed) {
      window.opener.focus()
      window.close()
      return
    }

    // A pasted link has no opener. Show the result in this tab instead.
    window.history.replaceState(null, '', window.location.pathname)
    document.documentElement.removeAttribute('data-login-approval')
    document.title = title
    approval.hidden = true
    mountLogin(org)
  }
  allow.addEventListener('click', () => finish(true))
  approval
    .querySelector('#approval-cancel')
    .addEventListener('click', () => finish(false))
}

function commandLabel(text) {
  const label = document.createElement('code')
  label.textContent = text
  return label
}

function showAccessHint(target, access = 'read') {
  target.replaceChildren(
    ...loginHint(access).map((text, i) => (i % 2 ? commandLabel(text) : text)),
  )
}

function mountLogin(initialResult) {
  const { setOpen, view } = mountCommandPreview(reset)
  const examples = view.querySelector('#login-examples')
  const prompt = view.querySelector('#login-prompt')
  const pending = view.querySelector('#login-pending')
  const result = view.querySelector('#login-result')
  const openButton = prompt.querySelector('#login-continue')
  const cancel = pending.querySelector('#login-cancel')
  const npm = () => view.dataset.version === 'v1'
  const link = pending.querySelector('#login-url')
  const group = prompt.querySelector('.preview-choices')
  const hint = prompt.querySelector('.npm-hint')
  const options = [...prompt.querySelectorAll('.preview-choice')]
  const place = mountChoiceAction(group, openButton)
  const { feedback, refresh } = mountPreviewLegend([])
  const choices = mountPreviewChoices(group, start, placeAction, feedback)
  const resultText = result.querySelector('#login-result-text')
  const resultHint = result.querySelector('#login-result-hint')
  let channel
  let browserTab

  function placeAction(index, animate = false) {
    place({ animate, hidden: currentStage !== prompt || index < 0, index })
    if (currentStage === prompt) {
      refresh(promptLegend(mac, index < 0 ? 'Select' : openButton.textContent))
    }
  }

  let currentStage = prompt
  function show(stage) {
    currentStage = stage
    const choosing = stage === prompt
    examples.hidden = stage !== examples
    prompt.hidden = stage === examples
    placeAction(choices.index)
    hint.hidden = !choosing
    for (const option of options) {
      option.disabled = !choosing
      option.querySelector('.preview-choice-mark').textContent = choosing
        ? choiceMarker
        : '✓'
    }
    pending.hidden = stage !== pending
    result.hidden = stage !== result
    if (!choosing) {
      refresh(loginLegend(mac, stage === pending ? 'pending' : 'done'))
    }
  }

  function stopWaiting() {
    channel?.close()
    channel = undefined
  }

  function showExamples() {
    stopWaiting()
    show(examples)
    showAccessHint(examples.querySelector('p.login-note'))
    showAccessHint(examples.querySelector('.login-callout p'))
  }

  function reset() {
    stopWaiting()
    show(prompt)
    choices.reset(true, window.location.hash === '#pick' && !npm() ? -1 : 0)
  }

  function openBrowser() {
    if (!browserTab || browserTab.closed) {
      browserTab = window.open(link.href, '_blank')
      if (!browserTab) {
        // A blocked popup can still use the standalone approval view.
        window.location.replace(link.href)
        window.location.reload()
      }
    } else {
      browserTab.focus()
    }
  }

  function start() {
    // eslint-disable-next-line n/no-unsupported-features/node-builtins -- This runs in the browser preview.
    const id = window.crypto.randomUUID().slice(-12)
    const url = new URL(window.location.href)
    url.hash = loginChoices[choices.index].value + '=' + id
    link.href = url.href
    link.textContent = url.href
    channel = approvalChannel(id)
    channel.addEventListener('message', ({ data }) => finish(data), {
      once: true,
    })
    browserTab = undefined
    show(pending)
    link.focus()
    openBrowser()
  }

  function finish(org) {
    stopWaiting()
    show(result)
    if (org) {
      const name = document.createElement('span')
      name.className = 'login-org'
      name.textContent = org
      resultText.replaceChildren('✓ ' + loginLabels.success, name, '.')
    } else {
      resultText.textContent = loginLabels.canceled
    }
    if (!org) {
      resultHint.replaceChildren(
        'Run ',
        commandLabel('socket login'),
        ' to try again.',
      )
    } else {
      showAccessHint(resultHint, loginChoices[choices.index].value)
    }
    result.querySelector('#login-restart').focus()
  }

  view.addEventListener('versionchange', () => {
    if (npm() && choices.index < 0) {
      choices.select(0)
    } else {
      placeAction(choices.index)
    }
  })
  openButton.addEventListener('click', start)
  cancel.addEventListener('click', () => {
    browserTab?.close()
    finish(null)
  })
  result.querySelector('#login-restart').addEventListener('click', reset)
  link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    openBrowser()
  })
  document.addEventListener('keydown', event => {
    if (
      event.isComposing ||
      document.querySelector('#preview-links:popover-open')
    ) {
      return
    }
    if (
      !view.hidden &&
      npm() &&
      event.ctrlKey &&
      event.key === 'c' &&
      !window.getSelection()?.toString()
    ) {
      event.preventDefault()
      if (!pending.hidden) {
        cancel.click()
      } else {
        setOpen(false)
      }
      return
    }
    if (
      view.hidden ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return
    }
    if (event.key === 'Escape' || event.key === 'q') {
      event.preventDefault()
      if (event.repeat) {
        return
      }
      if (pending.hidden) {
        setOpen(false)
      } else {
        cancel.click()
      }
    } else if (
      event.key === 'Enter' &&
      event.target === document.body &&
      !openButton.hidden &&
      !event.repeat
    ) {
      event.preventDefault()
      start()
    }
  })
  window.addEventListener('hashchange', () => {
    if (window.location.hash === '#callouts') {
      showExamples()
    } else if (
      currentStage === examples ||
      currentStage === prompt ||
      window.location.hash === '#pick'
    ) {
      reset()
    }
  })
  if (window.location.hash === '#callouts') {
    showExamples()
  } else if (initialResult === undefined) {
    show(prompt)
    choices.reset(true, window.location.hash === '#pick' && !npm() ? -1 : 0)
  } else {
    choices.select(scope === 'scan' ? 1 : 0)
    finish(initialResult)
  }
}

if (attempt && (scope === 'read' || scope === 'scan')) {
  mountApproval(attempt, scope)
} else {
  mountLogin()
}

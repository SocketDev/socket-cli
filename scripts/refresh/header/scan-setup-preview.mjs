/* global document, window */
import { mountChoiceAction, mountPreviewChoices } from './preview-choices.mjs'
import { renderPreviewJson } from './preview-json.mjs'
import { mac, mountPreviewLegend } from './preview-legend.mjs'
import { mountPreviewSplit } from './preview-resize.mjs'
import { mountCommandPreview } from './preview-size.mjs'
import { promptLegend } from '../../../src/utils/terminal/help/shortcuts.mts'
import {
  scanDefaults,
  setupAction,
  setupFields,
} from '../../../src/utils/terminal/scan-setup.mts'

const split = mountPreviewSplit(document.querySelector('#setup-divider'), () =>
  refreshReset(),
)
const { refreshReset, setOpen, view } = mountCommandPreview(reset, undefined, {
  label: 'Reset layout',
  ...split,
})
const legend = mountPreviewLegend([])
const flow = view.querySelector('.setup-flow')
const progress = flow.querySelector('#setup-progress')
const intro = flow.querySelector('#setup-intro')
const defaults = flow.querySelector('#setup-defaults')
const result = flow.querySelector('#setup-result')
const restart = result.querySelector('button')
const actions = flow.querySelector('.setup-actions')
const back = actions.querySelector('#setup-back')
const next = actions.querySelector('#setup-next')
const steps = new Map()
const unsetIndex = 2 // npm lists no, yes, then (leave default).
let current

for (const section of flow.querySelectorAll('[data-step]')) {
  const key = section.dataset.step
  const group = section.querySelector('.preview-choices')
  const input = section.querySelector('input')
  const unset = section.querySelector('[role="radio"][value=""]')
  const toggle =
    key !== 'command' && unset
      ? {
          unset,
          no: group.querySelector('[value="no"]'),
          npmNoIndex: unsetIndex,
        }
      : undefined
  const choices =
    group &&
    mountPreviewChoices(
      group,
      advance,
      key === 'command'
        ? placeNext
        : (index, userChange) => {
            // Switching versions alone preserves npm's explicit no. A new
            // native answer replaces it with the native default.
            if (userChange && toggle && toggle.unset.hidden) {
              toggle.npmNoIndex = unsetIndex
            }
            if (key === 'all') {
              updateTotal()
            }
          },
      legend.feedback,
    )
  steps.set(key, { section, input, choices, toggle })
}

// Only the npm prompt lists Cancel as an answer.
const commandStep = steps.get('command')
const place = mountChoiceAction(
  commandStep.section.querySelector('.preview-choices'),
  next,
)

function placeNext(index, animate = false) {
  const first = current === 'command'
  place({ animate: first && animate, index: first ? index : -1 })
  actions.toggleAttribute(
    'data-inline-action',
    first && view.dataset.version === 'v2',
  )
}

const cancelRow = commandStep.section.querySelector('[role="radio"][value=""]')
function syncChoices() {
  const native = view.dataset.version === 'v2'
  cancelRow.hidden = native
  if (cancelRow.hidden && !commandStep.choices.value) {
    commandStep.choices.select(0)
  }
  // The npm prompt has a separate unset choice. All three flags default to no.
  for (const { choices, toggle } of steps.values()) {
    if (!toggle) {
      continue
    }
    const { no, unset } = toggle
    const focused = document.activeElement
    unset.hidden = native
    no.querySelector('.preview-choice-label').textContent = native
      ? 'no (default)'
      : 'no'
    if (native) {
      // Keep an explicit npm "no" distinct from an unset flag on a round trip.
      toggle.npmNoIndex = choices.value === 'no' ? 0 : unsetIndex
      if (choices.value === '') {
        choices.select(0, focused === unset)
      }
    } else if (choices.value === 'no') {
      choices.select(toggle.npmNoIndex, focused === no)
    }
  }
  if (current === 'review') {
    renderDefaults(route())
  } else if (current === 'command') {
    placeNext(commandStep.choices.index)
  }
}
view.addEventListener('versionchange', syncChoices)
syncChoices()

function route() {
  return [
    'command',
    ...setupFields(
      commandStep.choices.value,
      steps.get('all').choices.value === 'yes',
    ),
    'review',
  ]
}

function renderDefaults(path) {
  const command = commandStep.choices.value
  const answers = {}
  for (const key of path.slice(1, -1)) {
    const { choices, input } = steps.get(key)
    const value = input ? input.value : choices.value
    answers[key] =
      choices && value === 'no' && view.dataset.version === 'v2' ? '' : value
  }
  const config = scanDefaults(
    command,
    answers,
    steps.get('githubApiUrl').input.defaultValue,
  )
  const value = { defaults: { scan: { [command]: config } } }
  renderPreviewJson(defaults, JSON.stringify(value, null, 2))
}

// Choosing all repos skips the repo picker. Update the total while the
// question is still on screen, including when the user comes back to it.
function updateTotal() {
  if (current === 'all') {
    renderProgress(route())
  }
}

function renderProgress(path) {
  const code = document.createElement('code')
  code.textContent = 'socket scan ' + commandStep.choices.value
  progress.replaceChildren(
    code,
    ' · Step ' + path.indexOf(current) + ' of ' + (path.length - 1),
  )
}

function show(key) {
  current = key
  for (const [name, step] of steps) {
    step.section.hidden = name !== key
  }
  flow.scrollTop = 0
  const first = key === 'command'
  const review = key === 'review'
  intro.hidden = !first
  progress.hidden = first
  back.hidden = first
  defaults.hidden = !review
  if (!first && key !== 'all') {
    const path = route()
    renderProgress(path)
    if (review) {
      renderDefaults(path)
    }
  }
  next.textContent = first ? setupAction : review ? 'Finish' : 'Next'
  next.toggleAttribute('data-forward', !first && !review)
  placeNext(commandStep.choices.index)
  const { choices, input } = steps.get(key)
  legend.refresh(
    promptLegend(mac, next.textContent, input ? 'input' : 'choice'),
  )
  if (input) {
    input.focus()
    input.select()
  } else {
    choices.select(choices.index, true)
  }
}

function advance() {
  if (current === 'review') {
    finish(steps.get('review').choices.value === 'yes')
  } else if (current === 'command' && !commandStep.choices.value) {
    finish(false)
  } else {
    const path = route()
    show(path[path.indexOf(current) + 1])
  }
}

function finish(saved) {
  steps.get(current).section.hidden = true
  current = undefined
  actions.hidden = true
  progress.hidden = true
  intro.hidden = true
  defaults.hidden = true
  result.hidden = false
  result.querySelector('p').textContent = saved
    ? '✓ Preview complete. No files changed.'
    : 'Setup canceled. No files changed.'
  legend.refresh(promptLegend(mac, restart.textContent, 'action'))
  restart.focus()
}

function reset() {
  for (const { choices, input, toggle } of steps.values()) {
    if (input) {
      input.value = input.defaultValue
    } else if (toggle) {
      toggle.npmNoIndex = unsetIndex
      choices.reset(false, toggle.unset.hidden ? 0 : toggle.npmNoIndex)
    } else {
      choices.reset()
    }
  }
  result.hidden = true
  actions.hidden = false
  show('command')
}

next.addEventListener('click', advance)
back.addEventListener('click', () => {
  const path = route()
  show(path[path.indexOf(current) - 1])
})
restart.addEventListener('click', () => {
  split.reset()
  reset()
})
document.addEventListener('keydown', event => {
  if (
    view.hidden ||
    event.isComposing ||
    document.querySelector('#preview-links:popover-open') ||
    event.metaKey ||
    event.altKey ||
    (event.target !== document.body && !view.contains(event.target))
  ) {
    return
  }
  const input = event.target.matches('input')
  if (event.ctrlKey) {
    if (
      event.key === 'c' &&
      !window.getSelection()?.toString() &&
      !(input && event.target.selectionStart !== event.target.selectionEnd)
    ) {
      setOpen(false)
    }
    return
  }
  if (event.key === 'Escape' || (!input && event.key === 'q')) {
    event.preventDefault()
    setOpen(false)
  } else if (
    event.key === 'Enter' &&
    !event.defaultPrevented &&
    !event.target.matches('button')
  ) {
    event.preventDefault()
    if (event.repeat) {
      return
    }
    if (current) {
      advance()
    } else {
      reset()
    }
  }
})
reset()

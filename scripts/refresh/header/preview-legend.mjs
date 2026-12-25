/* global document, window */
import { shortcutFeedback } from '../../../src/utils/terminal/help/shortcuts.mts'

// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Browser keyboard labels.
export const mac = /Mac|iPhone|iPad|iPod/u.test(window.navigator.platform)

export function mountPreviewLegend(groups, actions = {}) {
  const legend = document.querySelector('.keys')
  const view = legend.closest('#view')
  // A resting pointer should not highlight a second row during navigation.
  if (view.querySelector('.report-row')) {
    view.addEventListener('pointermove', () =>
      view.removeAttribute('data-keyboard'),
    )
  }
  const keys = new Map()
  const buttons = [...view.querySelectorAll('[data-shortcut]')]
  let pressedKey
  const feedback = shortcutFeedback(name => {
    pressedKey?.removeAttribute('data-pressed')
    pressedKey = keys.get(name)
    pressedKey?.setAttribute('data-pressed', '')
    for (const button of buttons) {
      button.toggleAttribute(
        'data-pressed',
        name === button.dataset.shortcut && !button.disabled,
      )
    }
  })
  function refresh(next) {
    feedback.clear()
    keys.clear()
    legend.replaceChildren()
    for (const { action, keys: labels } of next) {
      const group = document.createElement('span')
      const handler = actions[action]
      const target = handler ? document.createElement('button') : group
      if (handler) {
        target.type = 'button'
        target.className = 'legend-action'
        target.addEventListener('click', handler)
        group.append(target)
      }
      for (const [name, label] of Object.entries(labels)) {
        const key = document.createElement('kbd')
        key.textContent = label
        key.dataset.key = name
        if (name === 'pageup' || name === 'pagedown') {
          key.title = name === 'pageup' ? 'Page Up' : 'Page Down'
        }
        keys.set(name, key)
        target.append(key)
      }
      target.append(' ' + action)
      legend.append(group)
    }
  }
  refresh(groups)
  return { feedback, keys, refresh }
}

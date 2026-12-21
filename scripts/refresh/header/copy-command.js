/* eslint-disable n/no-unsupported-features/node-builtins -- The preview runs in the browser. */
/* global copyFeedbackMs, document, window */

for (const button of document.querySelectorAll(
  '.header-command, .copy-command',
)) {
  const command = button.querySelector('b, code')
  const status = button.querySelector('[role="status"], .copy-status')
  const header = button.classList.contains('header-command')
  let timer
  const copy = async () => {
    let copied
    try {
      await window.navigator.clipboard.writeText(command.textContent)
      copied = true
    } catch {
      const range = document.createRange()
      range.selectNodeContents(command)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      copied = document.execCommand('copy')
    }
    button.toggleAttribute('data-copied', copied)
    status.textContent = copied ? 'Copied!' : 'Select and copy'
    clearTimeout(timer)
    timer = setTimeout(() => {
      button.removeAttribute('data-copied')
      status.textContent = ''
    }, copyFeedbackMs)
  }
  button.addEventListener('click', event => {
    // A drag over the rebuild command selects a fragment for manual copying.
    if (!header && event.detail && !event.target.closest('.copy-action')) {
      const selection = window.getSelection()
      if (
        selection &&
        !selection.isCollapsed &&
        selection.containsNode(command, true)
      ) {
        return
      }
    }
    void copy()
  })
}

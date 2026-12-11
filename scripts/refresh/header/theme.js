/* eslint-disable n/no-unsupported-features/node-builtins -- This script runs only in the browser. */
/* global document, window */
{
  const key = 'socket-cli.preview.theme.v1'
  const system = window.matchMedia('(prefers-color-scheme: light)')
  const root = document.documentElement
  let preference
  let toggle

  function applyTheme(value) {
    preference = value === 'light' || value === 'dark' ? value : undefined
    const theme = preference ?? (system.matches ? 'light' : 'dark')
    root.dataset.theme = theme
    if (toggle) {
      toggle.title =
        theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'
      toggle.setAttribute('aria-label', toggle.title)
    }
  }

  // Set the palette before the browser parses either page's styles.
  try {
    preference = window.localStorage.getItem(key)
  } catch {
    // Standalone files can have storage disabled.
  }
  applyTheme(preference)
  system.addEventListener('change', () => applyTheme(preference))
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      applyTheme(event.newValue)
    }
  })
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.getElementById('theme-toggle')
    applyTheme(preference)
    // Preserve the selected command while comparing palettes.
    toggle.addEventListener('mousedown', event => event.preventDefault())
    toggle.addEventListener('click', () => {
      applyTheme(root.dataset.theme === 'light' ? 'dark' : 'light')
      try {
        window.localStorage.setItem(key, preference)
      } catch {
        // The toggle still works for this page.
      }
    })
  })
}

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
    // Standalone files have no navigation. On Portless, keep menu keys
    // from reaching the terminal, especially Escape while editing a CSV path.
    const menu = document.getElementById('preview-links')
    if (menu) {
      menu.addEventListener('toggle', event => {
        if (event.newState === 'open') {
          const current = menu.querySelector('[aria-current]')
          current.closest('details')?.setAttribute('open', '')
          current.focus()
        }
      })
      menu.addEventListener('keydown', event => {
        event.stopPropagation()
        const active = document.activeElement
        const group = active.closest('details')
        if (group && event.key === 'ArrowLeft') {
          event.preventDefault()
          group.open = false
          group.querySelector('summary').focus()
          return
        }
        if (group && event.key === 'ArrowRight' && active.matches('summary')) {
          event.preventDefault()
          group.open = true
          group.querySelector('a').focus()
          return
        }
        const links = [
          ...menu.querySelectorAll('div > a, summary, details[open] a'),
        ]
        const index = links.indexOf(active)
        const next = {
          ArrowDown: (index + 1) % links.length,
          ArrowUp: (index + links.length - 1) % links.length,
          Home: 0,
          End: links.length - 1,
        }[event.key]
        if (Number.isInteger(next)) {
          event.preventDefault()
          links[next].focus()
        }
      })
    }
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

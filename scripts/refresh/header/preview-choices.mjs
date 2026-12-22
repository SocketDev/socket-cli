export function mountPreviewChoices(group, onConfirm) {
  const rows = [...group.querySelectorAll('[role="radio"]')]
  let index = 0

  function select(next, focus = false) {
    index = (next + rows.length) % rows.length
    for (const [position, row] of rows.entries()) {
      const selected = position === index
      row.setAttribute('aria-checked', String(selected))
      row.tabIndex = selected ? 0 : -1
    }
    if (focus) {
      rows[index].focus({ preventScroll: true })
    }
  }

  group.addEventListener('click', event => {
    const next = rows.indexOf(event.target.closest('[role="radio"]'))
    if (next !== -1) {
      select(next, true)
    }
  })
  group.addEventListener('keydown', event => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      select(index + (event.key === 'ArrowUp' ? -1 : 1), true)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      onConfirm()
    }
  })

  return {
    select,
    get index() {
      return index
    },
    reset(focus = false) {
      select(0, focus)
    },
  }
}

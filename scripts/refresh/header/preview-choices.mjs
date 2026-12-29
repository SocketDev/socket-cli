/* global matchMedia */
import { moveChoice } from '../../../src/utils/terminal/choices.mts'

export function mountPreviewChoices(group, onConfirm, onSelect, feedback) {
  const rows = [...group.querySelectorAll('[role="radio"]')]
  const hint = group.closest('section')?.querySelector('.npm-hint')
  function setHint(hidden) {
    if (hint) {
      hint.hidden = hidden
    }
  }
  let index = 0

  function select(next, focus = false, animate = false) {
    index = next < 0 ? -1 : next % rows.length
    for (const [position, row] of rows.entries()) {
      const selected = position === index
      row.setAttribute('aria-checked', String(selected))
      row.tabIndex = selected || (index === -1 && position === 0) ? 0 : -1
    }
    onSelect?.(index, animate)
    if (focus) {
      const target = rows[Math.max(0, index)]
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
  }

  group.addEventListener('click', event => {
    const next = rows.indexOf(event.target.closest('[role="radio"]'))
    if (next !== -1 && !rows[next].disabled) {
      setHint(true)
      select(next, true, true)
      if (group.closest('[data-version="v1"]')) {
        onConfirm()
      }
    }
  })
  group.addEventListener('keydown', event => {
    const position = rows.indexOf(event.target)
    if (
      position === -1 ||
      event.isComposing ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    ) {
      return
    }
    const back = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
    if (back || event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault()
      setHint(true)
      const direction = back ? -1 : 1
      const next = moveChoice(
        index,
        direction,
        rows.length,
        i => rows[i].hidden || rows[i].disabled,
      )
      select(next, true, true)
      feedback.press(direction < 0 ? 'up' : 'down')
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) {
        if (index === -1) {
          select(position, true, true)
        } else {
          onConfirm()
        }
      }
    }
  })

  return {
    select,
    get index() {
      return index
    },
    get value() {
      return rows[index]?.value
    },
    reset(focus = false, initial = 0) {
      setHint(false)
      select(initial, focus)
    },
  }
}

export function mountChoiceAction(group, action) {
  const home = action.parentElement
  const panes = [...group.querySelectorAll('.preview-choice-pane')]
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const animations = new Map()

  return function place({ animate = false, hidden = false, index }) {
    const pane = group.closest('[data-version="v2"]') ? panes[index] : undefined
    const destination = pane ?? home
    const previous = action.parentElement
    const motion = Boolean(pane && animate && !reducedMotion.matches)
    const affected = [previous, destination].filter(
      (card, position, entries) =>
        panes.includes(card) && entries.indexOf(card) === position,
    )
    const heights = motion
      ? affected.map(card => card.getBoundingClientRect().height)
      : []
    for (const card of affected) {
      animations.get(card)?.cancel()
      animations.delete(card)
    }
    if (destination !== previous) {
      destination.append(action)
    }
    action.hidden = hidden
    if (motion) {
      const targets = affected.map(card => card.getBoundingClientRect().height)
      for (const [position, card] of affected.entries()) {
        const height = targets[position]
        const from = heights[position]
        if (from !== height) {
          animations.set(
            card,
            card.animate(
              [
                { height: from + 'px', overflow: 'clip' },
                { height: height + 'px', overflow: 'clip' },
              ],
              { duration: 140, easing: 'cubic-bezier(.22, .8, .32, 1)' },
            ),
          )
        }
      }
    }
  }
}

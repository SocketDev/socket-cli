/* global window */
/* eslint-disable n/no-unsupported-features/node-builtins -- Storage belongs to the preview browser. */
// Measure one step in pixels at the start of each drag or key press.
export function mountHorizontalResize(handle, measure, resize, persist) {
  let drag
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) {
      return
    }
    event.preventDefault()
    drag = { ...measure(), x: event.clientX, pointer: event.pointerId }
    handle.setPointerCapture(event.pointerId)
  })
  handle.addEventListener('pointermove', event => {
    if (
      drag?.pointer !== event.pointerId ||
      (!drag.moved && event.clientX === drag.x)
    ) {
      return
    }
    drag.moved = true
    resize(drag.start + (event.clientX - drag.x) / drag.cell)
  })
  handle.addEventListener('lostpointercapture', event => {
    if (drag?.pointer === event.pointerId) {
      if (drag.moved) {
        persist()
      }
      drag = undefined
    }
  })
  handle.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) {
      return
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const { start } = measure()
      resize(start + (event.key === 'ArrowLeft' ? -1 : 1))
      persist()
    }
  })
}

export function mountPreviewSplit(divider, onChange) {
  const container = divider.parentElement
  const report = divider.closest('[data-report]').dataset.report
  const splitKey = `socket-cli.${report}-preview.split.v1`
  const initialSplit = Number(divider.ariaValueNow)
  let split = initialSplit

  function resizeSplit(value) {
    const next = Math.max(
      Number(divider.ariaValueMin),
      Math.min(Number(divider.ariaValueMax), Math.round(value * 10) / 10),
    )
    if (next === split) {
      return
    }
    split = next
    container.style.setProperty('--preview-split', split + '%')
    divider.ariaValueNow = String(split)
  }

  function persistSplit() {
    onChange()
    try {
      if (split === initialSplit) {
        window.localStorage.removeItem(splitKey)
      } else {
        window.localStorage.setItem(splitKey, String(split))
      }
    } catch {
      // A standalone preview may have no storage.
    }
  }

  function resetSplit() {
    resizeSplit(initialSplit)
    persistSplit()
  }

  try {
    const saved = Number(window.localStorage.getItem(splitKey))
    if (Number.isFinite(saved) && saved > 0) {
      resizeSplit(saved)
    }
  } catch {
    // Use the default split when storage is unavailable.
  }

  mountHorizontalResize(
    divider,
    () => ({
      start: split,
      cell:
        (container.clientWidth -
          parseFloat(window.getComputedStyle(container).paddingRight)) /
        100,
    }),
    resizeSplit,
    persistSplit,
  )
  divider.addEventListener('dblclick', resetSplit)
  divider.addEventListener('keydown', event => {
    if (
      event.key === 'Enter' &&
      !event.isComposing &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault()
      resetSplit()
    }
  })

  return { changed: () => split !== initialSplit, reset: resetSplit }
}

export type AlertBar = {
  cells: number
  draw: (bar: string, tip?: { glyph: string; opacity: number }) => void
}

// Fade in the leading half-line, then the full line, even for a one-cell bar.
const stepsPerCell = 16

// Only newly visible ranks grow.
export function createAlertBars() {
  let shown = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: AlertBar[] = []

  function finish() {
    clearTimeout(timer)
    for (const bar of pending) {
      bar.draw('━'.repeat(bar.cells))
    }
    pending = []
  }

  function show(bars: AlertBar[], animate: boolean) {
    finish()
    const next = bars.slice(shown)
    shown = Math.max(shown, bars.length)
    if (!animate) {
      return
    }
    pending = next.filter(bar => bar.cells > 0)
    if (!pending.length) {
      return
    }
    const start = performance.now()
    const last = pending.map(() => -1)
    function paint() {
      const elapsed = performance.now() - start
      const fraction = Math.min(1, elapsed / 450)
      const progress = fraction * (1.5 - 0.5 * fraction)
      pending.forEach(({ cells, draw }, index) => {
        const step = Math.floor(cells * stepsPerCell * progress)
        if (step === last[index]) {
          return
        }
        last[index] = step
        const bar = '━'.repeat(Math.floor(step / stepsPerCell))
        const part = (step % stepsPerCell) / stepsPerCell
        if (part) {
          draw(bar, { glyph: part <= 0.5 ? '╸' : '━', opacity: part })
        } else {
          draw(bar)
        }
      })
      if (fraction < 1) {
        timer = setTimeout(paint, 1000 / 30)
      } else {
        pending = []
      }
    }
    paint()
  }

  return {
    show,
    finish,
    dispose() {
      clearTimeout(timer)
      pending = []
      shown = 0
    },
  }
}

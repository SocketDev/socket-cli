/* global document MutationObserver Option */
import { replayIssue } from './timing.mts'

export function displayBytes(n) {
  if (n < 1000) {
    return Math.round(n) + ' B'
  }
  return n < 1e6 ? (n / 1000).toFixed(1) + ' KB' : (n / 1e6).toFixed(2) + ' MB'
}

// Count the time spent on each part, including a partial final sweep.
function budget(
  { cycleMs: cycle, loopMs, periods, sweep, sweepMs },
  gleam,
  seconds,
) {
  const ms = seconds * 1000
  const active = end => Math.floor(ms / cycle) * end + Math.min(ms % cycle, end)
  const sweepTime = active(sweepMs)
  const shieldTime = sweepMs ? active(sweep.handoff) : 0
  return {
    drawing: loopMs ? ms : sweepTime,
    shield: periods.shield && gleam.shield ? shieldTime : 0,
    word: periods.word && gleam.word ? sweepTime - shieldTime : 0,
  }
}

// Use the built cost per draw and per second of moving highlights. A new
// light layer has no sample until the next build.
export function estimateMotion(built, draft, graphics) {
  if (!draft.drawing) {
    return 0
  }
  if (
    !built.drawing ||
    (draft.shield && !built.shield) ||
    (draft.word && !built.word)
  ) {
    return undefined
  }
  const commands =
    ((graphics.total - graphics.pixels) * draft.drawing) / built.drawing
  const lit = built.shield + built.word
  return (
    commands + (lit ? (graphics.pixels * (draft.shield + draft.word)) / lit : 0)
  )
}

function rows(id, entries) {
  const list = document.getElementById(id)
  list.replaceChildren()
  for (const [name, value, kind] of entries) {
    const row = document.createElement('div')
    if (kind) {
      row.className = kind
    }
    const label = document.createElement('dt')
    label.textContent = name
    const amount = document.createElement('dd')
    amount.textContent = typeof value === 'number' ? displayBytes(value) : value
    row.append(label, amount)
    list.append(row)
  }
}

export function mountTraffic(
  { bars, cacheBytes, columns, move, rates, seconds, still, text },
  preferences,
  save,
  savedTiming,
  savedGleam = { shield: 1, word: 1 },
) {
  if (cacheBytes) {
    const note = document.getElementById('cache-note')
    note.hidden = false
    note.textContent = `The CLI reads one rate from disk. The cache for all rates takes ${displayBytes(cacheBytes)}.`
  }
  const select = document.getElementById('traffic-rate')
  const transfer = document.getElementById('traffic-transfer')
  if (preferences.trafficTransfer === 'direct') {
    transfer.value = 'direct'
  }
  function selectedGraphics() {
    const rate = rates[select.selectedIndex]
    return transfer.value === 'local' ? rate.local : rate.graphics
  }
  for (const { fps } of rates) {
    select.add(new Option(fps + ' FPS', String(fps)))
  }
  select.value = String(
    rates.find(rate => rate.fps === preferences.trafficRate)?.fps ?? 60,
  )
  const baseline = budget(savedTiming, savedGleam, seconds)
  let current, issue
  function renderDraft() {
    if (!current) {
      return
    }
    const rate = document.getElementById('draft-rate')
    const note = document.getElementById('traffic-draft')
    if (issue) {
      rate.textContent = current.drawing ? 'Draft only' : '0 B/s'
      note.textContent =
        'To build the CLI logo, use a five-second loop. ' + issue
      return
    }
    const { fps } = rates[select.selectedIndex]
    const count = Math.round((current.drawing * fps) / 1000)
    const estimate = estimateMotion(baseline, current, selectedGraphics())
    rate.textContent =
      estimate === undefined
        ? 'Rebuild'
        : displayBytes(estimate / seconds) + '/s'
    note.textContent =
      `About ${count} frames in ${seconds} seconds with your settings. ` +
      (estimate === undefined
        ? 'Rebuild to measure the new motion.'
        : 'The gleam repeats every five seconds. Rebuild to measure art changes.')
  }
  function renderRate() {
    const { blocks, chunks, direct, shared, sheet } =
      rates[select.selectedIndex]
    const graphics = selectedGraphics()
    const local = transfer.value === 'local'
    const transferNote = document.getElementById('transfer-note')
    if (graphics.opening && !graphics.uploads) {
      transferNote.textContent =
        'The terminal keeps the light strips and reuses them on each sweep.'
    } else {
      transferNote.textContent = local
        ? `Extra highlights use ${displayBytes(graphics.sharedBytes)} of shared memory over ${seconds} seconds.`
        : 'Extra highlights travel in direct chunks.'
    }
    document.getElementById('graphic-rate').textContent =
      displayBytes(graphics.total / seconds) + '/s'
    document.getElementById('block-rate').textContent =
      displayBytes(blocks.total / seconds) + '/s'
    rows('traffic-start', [
      ['Resting logo', still],
      ['Move resting logo', move],
      ['Unicode block logo', text],
      ['Sprite sheet (PNG)', sheet],
      ['Shared memory message', shared],
      [`Direct upload · ${chunks} chunks`, direct, 'total'],
      ['Included text overhead', direct - sheet, 'part'],
      ['First sweep upload', graphics.opening + graphics.openingShared],
      [
        'Sheet and first sweep',
        (local ? shared + sheet : direct) +
          graphics.opening +
          graphics.openingShared,
        'total',
      ],
    ])
    const note = document.getElementById('sheet-note')
    const smaller = rates.find(
      rate => rate.fps > Number(select.value) && rate.sheet < sheet,
    )
    note.hidden = !smaller
    note.textContent = smaller
      ? `This rate needs frames farther down the sheet than ${smaller.fps} FPS, so the first upload is larger.`
      : ''
    rows('traffic-motion', [
      [`Graphics · ${graphics.writes} draws`, graphics.total, 'total'],
      [`Highlights · ${graphics.uploads} uploads`, graphics.pixels, 'part'],
      [
        local ? 'Shared memory messages' : 'Direct chunks',
        String(graphics.messages),
        'part',
      ],
      [
        `Image placements · ${graphics.placementCount}`,
        graphics.placements,
        'part',
      ],
      ['Cursor moves and cleanup', graphics.controls, 'part'],
      ['Largest frame in first 5 s', graphics.openingPeak],
      ['Largest frame in 10 s', graphics.peak],
      [`Unicode block · ${blocks.writes} writes`, blocks.total, 'total'],
      ['Spinner checks', String(blocks.checks), 'part'],
      ['Checks with no write', String(blocks.checks - blocks.writes), 'part'],
    ])
    renderDraft()
  }
  function renderBars() {
    const theme =
      document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
    const sample = bars[theme]
    document.getElementById('bar-note').textContent =
      `For a ${columns}-column bar in ${theme} mode. The terminal keeps two heights so it can move a bar without a fresh upload.`
    rows('traffic-bars', [
      ['First selection', sample.selection],
      ['Move selection', sample.move],
      ['First hover', sample.over],
      ['First wrapped row', sample.wrapped],
      ['Back to one line', sample.reuse],
      ['Free all three images', sample.cleanup],
    ])
  }
  new MutationObserver(renderBars).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })
  transfer.addEventListener('change', () => {
    save('trafficTransfer', transfer.value)
    renderRate()
  })
  select.addEventListener('change', () => {
    save('trafficRate', Number(select.value))
    renderRate()
  })
  renderRate()
  renderBars()
  return (timing, gleam) => {
    current = budget(timing, gleam, seconds)
    issue = replayIssue(timing, gleam)
    renderDraft()
  }
}

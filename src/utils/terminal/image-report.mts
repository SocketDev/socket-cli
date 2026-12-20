import { saveIcon } from './report-actions.mts'

import type { ImageResult } from '../../commands/optimize/images/report.mts'

export type ImageAction = 'save' | 'check'
export type ImageOperation = ImageAction | 'all'

export const imageActionLabels = {
  save: 'Save',
  checking: 'Checking…',
}

const imageStatuses = {
  preview: {
    label: 'ready',
    icon: '○',
    meaning: 'The smaller file passed the pixel check.',
    action: 'save',
  },
  saved: {
    label: 'saved',
    icon: '✓',
    meaning: 'Saved the smaller image.',
    action: undefined,
  },
  unchanged: {
    label: 'unchanged',
    icon: '-',
    meaning: 'No smaller file. Kept the original.',
    action: undefined,
  },
  skipped: {
    label: 'skipped',
    icon: '⏭',
    meaning: 'Socket could not verify this file.',
    action: 'check',
  },
  error: {
    label: 'error',
    icon: '✖',
    meaning: 'Check or save failed. Fix it and recheck.',
    action: 'check',
  },
} as const

// Use pixels in the mockup and terminal cells in OpenTUI. Keep the icon clear.
export function imageReasonPlacement(
  width: number,
  height: number,
  center: number,
  top: number,
  bottom: number,
  popupWidth: number,
) {
  const above = top > height - bottom
  return {
    above,
    left: Math.max(
      0,
      Math.min(width - popupWidth, Math.round(center - popupWidth / 2)),
    ),
    space: above ? top : height - bottom,
  }
}

export type ImageMode = 'text' | 'interactive' | 'dry-run'

function statusLabel(status: ImageResult['status'], mode: ImageMode) {
  if (mode === 'text') {
    return imageStatuses[status].label
  }
  const icon =
    mode === 'interactive' && status === 'preview'
      ? saveIcon
      : imageStatuses[status].icon
  return statusInset + icon
}

// Center the two-cell icon under the word Status.
export const statusInset = '  '

function imageCount(count: number) {
  return count + (count === 1 ? ' image' : ' images')
}

export type ImageSort = { column: number; descending: boolean }

export const defaultImageSort: ImageSort = { column: 1, descending: false }

export function nextImageSort(
  sort: ImageSort | undefined,
  column: number,
): ImageSort {
  return {
    column,
    descending: sort?.column === column ? !sort.descending : column < 3,
  }
}

// Keep saved images beside those still available to save.
const statusOrder = { preview: 0, saved: 1, skipped: 2, unchanged: 3, error: 4 }

function imageValue(row: ImageResult, column: number) {
  if (column === 3) {
    return statusOrder[row.status]
  }
  if (column === 0) {
    return row.before
  }
  if (column === 1) {
    return row.after
  }
  return row.before ? (row.before - row.after) / row.before : 0
}

export function savings(before: number, after: number) {
  return before ? ((100 * (before - after)) / before).toFixed(1) : '0.0'
}

export function imageKilobytes(bytes: number) {
  // Ten bytes make one hundredth of a decimal kilobyte.
  return (Math.round(bytes / 10) / 100).toFixed(2) + ' kB'
}

// Use decimal units in the terminal. Keep exact byte counts in JSON and CSV.
export function imageSize(bytes: number) {
  if (bytes < 1000) {
    return bytes + ' B'
  }
  if (bytes < 1e6) {
    return imageKilobytes(bytes)
  }
  const [unit, scale] = bytes >= 1e9 ? ['GB', 1e9] : ['MB', 1e6]
  const size = bytes / scale
  return size.toFixed(size < 10 ? 2 : 1) + ' ' + unit
}

// The browser supplies fixture names. The CLI strips terminal codes from paths and errors.
export function formatImageTable(
  rows: readonly ImageResult[],
  write: boolean,
  displayFile: (file: string) => string,
  reportText: (text: string) => string,
  mode: ImageMode = 'text',
  initialSort?: ImageSort,
) {
  let before = 0
  let after = 0
  let saved = 0
  let ready = 0
  let eligible = 0
  const cells = rows.map(row => {
    before += row.before
    after += row.after
    if (row.status === 'saved') {
      saved += row.before - row.after
    }
    if (row.status === 'preview') {
      ready += row.before - row.after
      if (mode === 'interactive') {
        eligible++
      }
    }
    const original = imageSize(row.before)
    const optimized = imageSize(row.after)
    // A small saving should never look like two identical sizes.
    const exact = original === optimized && row.before !== row.after
    return [
      exact ? row.before + ' B' : original,
      exact ? row.after + ' B' : optimized,
      savings(row.before, row.after) + '%',
      statusLabel(row.status, mode),
      displayFile(row.file),
    ]
  })
  const applied = !ready && (write || saved > 0)
  const headings = [
    'Before',
    'After',
    applied ? 'Saved' : 'Savings',
    'Status',
    'File',
  ]
  const widths = headings.map(
    (h, i) => h.length + (mode !== 'text' && i < 3 ? 2 : 0),
  )
  // Leave space for the longest icon hint in the terminal.
  if (mode !== 'text') {
    widths[3] = 8
  }
  for (const row of cells) {
    row.forEach((value, i) => {
      widths[i] = Math.max(widths[i]!, value.length)
    })
  }
  const pad = (row: string[]) =>
    row.map((v, i) =>
      i < 3 ? v.padStart(widths[i]!) : i === 3 ? v.padEnd(widths[i]!) : v,
    )
  const count = imageCount(rows.length)
  const saveAll = eligible ? 'all images (' + eligible + ') ' + saveIcon : ''
  const summary =
    mode === 'interactive'
      ? [
          count,
          saved && imageSize(saved) + ' saved',
          ready && imageSize(ready) + (saved ? ' left to save' : ' to save'),
          !ready && !saved && 'No savings',
        ]
          .filter(Boolean)
          .join(' · ')
      : ready && saved
        ? `${count} · ${imageSize(saved)} saved · ${imageSize(ready)} left to save`
        : `${applied ? 'Applied' : 'Preview'} · ${count} · ${imageSize(before - after)} ${applied ? 'saved' : 'smaller'} (${savings(before, after)}%)`
  const padded = cells.map(pad)
  function sorted(sort?: ImageSort) {
    // Keep updates and CSV rows keyed to the source, even when the view moves.
    const order = rows.map((_, i) => i)
    const headers = [...headings]
    if (sort) {
      const { column, descending } = sort
      headers[column] += descending ? ' ↓' : ' ↑'
      if (column === 4) {
        // Source rows already use natural file order.
        if (descending) {
          order.reverse()
        }
      } else {
        const values = rows.map(row => imageValue(row, column))
        const sign = descending ? -1 : 1
        order.sort((a, b) => sign * (values[a]! - values[b]!))
      }
    }
    // Keep the active heading visible when the terminal narrows.
    const metric = sort && sort.column < 3 ? sort.column : 1
    const columns = (compact: boolean) =>
      compact ? [metric, 3, 4] : [0, 1, 2, 3, 4]
    const statusOffset = (compact: boolean) =>
      compact ? widths[metric]! + 2 : widths[0]! + widths[1]! + widths[2]! + 6
    const at = (index: number) => rows[order[index]!]
    const detail = (index: number, separator = '\n') => {
      const row = at(index)!
      const original = imageKilobytes(row.before)
      const size =
        row.before === row.after
          ? original
          : `${original} → ${imageKilobytes(row.after)}`
      const lines = [reportText(row.file), size.replaceAll(' kB', '\u00a0kB')]
      const status = imageStatuses[row.status]
      lines.push(
        row.message && row.message !== '0 changed pixels'
          ? reportText(row.message)
          : status.meaning,
      )
      return lines.join(separator)
    }
    return {
      summary,
      saveAll,
      eligible,
      columns,
      statusOffset,
      headers: pad(headers),
      rows: order.map(index => padded[index]!),
      order,
      sort,
      sorted,
      status: (index: number) => at(index)?.status,
      explains(index: number) {
        const status = at(index)?.status
        return status === 'skipped' || status === 'error'
      },
      hint(index: number) {
        const row = at(index)!
        if (row.status === 'preview' && mode === 'interactive') {
          return imageActionLabels.save
        }
        return imageStatuses[row.status].label
      },
      reason(index: number) {
        const row = at(index)!
        return (row.message || imageStatuses[row.status].meaning)
          .split(/\r?\n/u)
          .map(reportText)
          .join('\n')
      },
      detail,
      action(index: number): ImageAction | undefined {
        const row = at(index)
        if (!row || !/\.(png|svg)$/iu.test(row.file)) {
          return undefined
        }
        const action = imageStatuses[row.status].action
        return mode === 'dry-run' && action === 'save' ? undefined : action
      },
      file: (index: number) => at(index)?.file,
    }
  }
  return sorted(initialSort)
}

// A picker may stay open while the user moves through the report.
export function imageControls(
  actionAt: (index: number) => ImageAction | undefined,
  eligible: () => number,
  update: (index: number, action: ImageOperation) => Promise<void>,
  display: (
    label: string,
    shortcut: ImageAction | undefined,
    canSaveAll: boolean,
  ) => void,
) {
  let index = 0
  let busy = false
  function paint(label: string) {
    display(label, busy ? undefined : actionAt(index), !busy && eligible() > 0)
  }
  async function activate(all = false) {
    const action = all ? 'all' : actionAt(index)
    if (busy || !action || (all && !eligible())) {
      return
    }
    const current = index
    busy = true
    paint(action === 'check' ? imageActionLabels.checking : '')
    let message = ''
    try {
      await update(current, action)
      if (
        action === 'check' &&
        current === index &&
        actionAt(index) === 'check'
      ) {
        message = 'Rechecked file.'
      }
    } catch (error) {
      message =
        error instanceof Error ? error.message : 'Could not save images.'
    } finally {
      busy = false
      paint(message)
    }
  }
  return {
    select(next: number) {
      index = next
      if (!busy) {
        paint('')
      }
    },
    activate,
    saveAll: () => activate(true),
  }
}

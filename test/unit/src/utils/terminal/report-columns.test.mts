import { expect, it } from 'vitest'

import {
  columnTracks,
  createReportColumns,
  previewCellLength,
  reportColumnSize,
  resizeColumn,
  sortReportRows,
} from '../../../../../src/utils/terminal/report-columns.mts'

const event = reportColumnSize('Event', ['Alert 2', 'Alert 10'], false)
const actor = reportColumnSize('Actor', ['person@example.org'], false)
const when = reportColumnSize('When', ['2026-12-01', '12.5 hr. ago'], true)
const sizes = [event, actor, when]

it('reverses a sort on the same column and starts each new sort in order', () => {
  const table = createReportColumns(sizes)
  expect(table.sortColumn).toBe(-1)
  table.sort(0)
  expect(table.direction).toBe(1)
  table.sort(0)
  expect(table.direction).toBe(-1)
  table.sort(1)
  expect(table.sortColumn).toBe(1)
  expect(table.direction).toBe(1)
})

it('pins only earlier flexible columns on drag and keeps the full date', () => {
  const table = createReportColumns(sizes)
  table.widths[0] = 19
  table.widths[1] = 'fit'
  const reads: number[] = []
  const measure = (i: number) => {
    reads.push(i)
    return 25
  }
  expect(table.resize(2, 2, measure)).toBe(true)
  expect(table.widths).toEqual([19, 25, when.minimum])
  expect(table.resize(2, 3, measure)).toBe(false)
  expect(table.resize(2, 200, measure)).toBe(true)
  expect(table.widths).toEqual([19, 25, 120])
  expect(reads).toEqual([1])
})

it('sorts numbers naturally, keeps ties stable and leaves the input in place', () => {
  const rows = ['Alert 10', 'Alert 2', 'alert 2']
  expect(sortReportRows(rows, 1, row => row)).toEqual([
    'Alert 2',
    'alert 2',
    'Alert 10',
  ])
  expect(sortReportRows(rows, -1, row => row)).toEqual([
    'Alert 10',
    'Alert 2',
    'alert 2',
  ])
  expect(rows).toEqual(['Alert 10', 'Alert 2', 'alert 2'])
})

it('reads each timestamp once and keeps invalid dates last in both directions', () => {
  const earlier = '2026-12-12T09:45:00+02:00'
  const later = '2026-12-12T08:00:00Z'
  const rows = ['', later, 'invalid', earlier]
  let reads = 0
  const ordered = sortReportRows(
    rows,
    1,
    row => {
      reads++
      return row
    },
    true,
  )
  expect(reads).toBe(rows.length)
  expect(ordered).toEqual([earlier, later, '', 'invalid'])
  expect(sortReportRows(rows, -1, row => row, true)).toEqual([
    later,
    earlier,
    '',
    'invalid',
  ])
})

it('leaves room for full dates and gives more space to email addresses', () => {
  expect(when.minimum).toBe(13)
  expect(actor.preferred).toBeGreaterThan(event.preferred!)
  const tracks = columnTracks(sizes, [], 75)
  expect(tracks[2]).toBe(13)
  expect(tracks.reduce((sum, n) => sum + n)).toBe(75)
  expect(columnTracks(sizes, ['fit', null, null], 75)).toEqual([10, 52, 13])
  expect(columnTracks(sizes, [null, 'fit', null], 34)).toEqual([9, 12, 13])
  expect(columnTracks(sizes, [14.5, null, 'fit'], 75)).toEqual([14.5, 47.5, 13])
})

it('sizes to the 80th percentile and keeps full lengths for fit', () => {
  const values = ['a', 'b', '🦀'.repeat(15), 'z'.repeat(200), 'q'.repeat(20)]
  expect(reportColumnSize('Name', values, false)).toEqual({
    minimum: 8,
    preferred: 30,
    longest: 200,
  })
  expect(reportColumnSize('Name', values.slice(0, 3), false).longest).toBe(30)
  expect(
    reportColumnSize('Actor', ['bad@', 'user@example.org'], false).minimum,
  ).toBe(12)
  expect(reportColumnSize('Name', ['x'.repeat(900)], false).preferred).toBe(30)
})

it('bounds manual widths and fits long names only when space allows', () => {
  const name = reportColumnSize(
    'Name',
    ['short', 'a', 'b', 'c', 'x'.repeat(200)],
    false,
  )
  expect(name.preferred).toBe(12)
  expect(resizeColumn(name, 1)).toBe(8)
  expect(resizeColumn(name, 300)).toBe(120)
  expect(columnTracks([name, actor], ['fit', null], 40)).toEqual([28, 12])
  expect(columnTracks([name, actor], [], 10)).toEqual([8, 12])
  expect(reportColumnSize('Name', ['界'], false, () => 2).longest).toBe(2)
  expect(reportColumnSize('Name', [], false).longest).toBe(0)
  expect(reportColumnSize('When', [], true).minimum).toBe(8)
})

it.each([
  ['plain ASCII', 11],
  ['東京', 4],
  ['ＡＢ', 4],
  ['👩🏽‍💻', 2],
  ['🇯🇵', 2],
  ['e\u0301', 1],
  ['1️⃣', 2],
])('measures preview text %s in %d cells', (text, cells) => {
  expect(previewCellLength(text)).toBe(cells)
})

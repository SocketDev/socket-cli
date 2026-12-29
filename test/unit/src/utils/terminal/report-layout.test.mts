import { expect, it } from 'vitest'

import {
  createFieldExpansion,
  reportDetailParts,
  reportTableRows,
  reportTableTitle,
} from '../../../../../src/utils/terminal/report-layout.mts'
import { screenTitles } from '../../../../../src/utils/terminal/screen-titles.mts'

it('marks the event ID divider without styling pipes in values', () => {
  const detail = [
    'Type: repo.create | ID: 42',
    'User agent: example | browser',
    '',
    'Payload',
    '  source: one | two',
  ].join('\n')
  const parts = reportDetailParts(detail)
  expect(parts.map(part => part.text).join('')).toBe(detail)
  expect(parts.filter(part => part.kind === 'separator')).toEqual([
    { kind: 'separator', text: '|' },
  ])
  expect(
    parts.filter(part => part.kind === 'label').map(part => part.text),
  ).toEqual(['Type:', 'ID:', 'User agent:', 'Payload', '  source:'])
})

it('keeps a blank cell in place when a field is missing', () => {
  expect(
    reportTableRows(screenTitles.auditLog, [['id', 'today', ' scan ']]),
  ).toEqual([['scan', '', 'today']])
})

it('counts events and threats in the report title', () => {
  expect(reportTableTitle(screenTitles.auditLog, 0)).toBe(
    'Socket Audit Log · 0 events',
  )
  expect(reportTableTitle(screenTitles.auditLog, 1)).toBe(
    'Socket Audit Log · 1 event',
  )
  expect(reportTableTitle(screenTitles.threatFeed, 2)).toBe(
    'Socket Threat Feed · 2 threats',
  )
})

it('forgets expanded fields when they fit or a different record opens', () => {
  const fields = createFieldExpansion()
  expect(fields.toggle(2)).toBeUndefined()
  expect(fields.update(2, true)).toBe(false)
  expect(fields.toggle(2)).toBe(true)
  expect(fields.update(2, true)).toBe(true)
  expect(fields.toggle(2)).toBe(false)
  fields.toggle(2)
  expect(fields.update(2, false)).toBeUndefined()
  expect(fields.toggle(2)).toBeUndefined()
  expect(fields.update(2, true)).toBe(false)
  fields.toggle(2)
  fields.clear()
  expect(fields.toggle(2)).toBeUndefined()
  expect(fields.update(2, true)).toBe(false)
})

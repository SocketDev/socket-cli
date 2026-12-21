import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import {
  overrideInventory,
  planLedgerUpdate,
  readOverrideLedger,
  serializeOverrideLedger,
} from '../../../../../src/commands/optimize/override-ledger.mts'

const source = 'pnpm-workspace.yaml'
const owned = {
  path: source,
  field: 'overrides' as const,
  selector: 'gopd',
  value: 'npm:@socketregistry/gopd@^1',
  reason: 'Socket replacement',
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'override-ledger-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  return { root, ledger: await readOverrideLedger(root) }
}

it('records new pins and updates a pin only when its old value matches', async () => {
  const { ledger, root } = await fixture()
  expect(ledger.before).toBeUndefined()
  expect(planLedgerUpdate(ledger, [], {})).toBeUndefined()
  const add = { ...owned, after: owned.value }
  expect(
    planLedgerUpdate(ledger, [{ ...add, before: '1.0.0' }], { gopd: '1.0.0' }),
  ).toBeUndefined()
  const file = planLedgerUpdate(ledger, [add], {})!
  await fs.writeFile(file.filename, file.after)
  const saved = await readOverrideLedger(root)
  expect(saved.entries).toEqual([owned])
  const bumped = planLedgerUpdate(
    saved,
    [{ ...add, before: owned.value, after: '2' }],
    { gopd: owned.value },
  )!
  expect(JSON.parse(bumped.after).entries).toEqual([{ ...owned, value: '2' }])
  const changedOverrides: Array<Record<string, string>> = [
    { gopd: 'manually changed' },
    {},
  ]
  for (const originalOverrides of changedOverrides) {
    const relinquished = planLedgerUpdate(saved, [], originalOverrides)!
    const entries = JSON.parse(relinquished.after).entries
    expect(entries).toEqual([])
    const [recreated] = overrideInventory(
      source,
      { gopd: owned.value },
      entries,
      new Set(),
    )
    expect(recreated).toMatchObject({ owner: 'untracked', candidate: false })
  }
})

it.each([
  ['{"version":1,"entries":[null]}', /Invalid override records/],
  ['{broken', /Invalid JSON/],
  ['{"version":2,"entries":[]}', /Unsupported override ledger version/],
  [serializeOverrideLedger([owned, owned]), /Duplicate/],
  [
    serializeOverrideLedger([{ ...owned, path: '../outside' }]),
    /Invalid override records/,
  ],
])('refuses invalid metadata without writing to it', async (source, error) => {
  const { ledger, root } = await fixture()
  await fs.writeFile(ledger.filename, source)
  await expect(readOverrideLedger(root)).rejects.toThrow(error)
  expect(await fs.readFile(ledger.filename, 'utf8')).toBe(source)
})

it('reports absent, edited, moved, and complex selectors separately', () => {
  const manual = { ...owned, selector: 'manual' }
  const moved = { ...owned, selector: 'moved', path: 'old/pnpm-workspace.yaml' }
  const nested = { ...owned, selector: 'foo>bar' }
  const pins = {
    gopd: owned.value,
    manual: 'edited',
    moved: owned.value,
    'foo>bar': '1',
    active: '1',
  }
  const active = { ...owned, selector: 'active', value: '1' }
  const entries = [owned, manual, moved, { ...nested, value: '1' }, active]
  const rows = overrideInventory(source, pins, entries, new Set(['active']))
  expect(
    rows.map(row => [row.selector, row.owner, row.active, row.candidate]),
  ).toEqual([
    ['gopd', 'socket', false, true],
    ['manual', 'edited', false, false],
    ['moved', 'untracked', false, false],
    ['foo>bar', 'socket', null, false],
    ['active', 'socket', true, false],
  ])
})

it('rejects a directory in place of the ownership ledger', async () => {
  const { ledger, root } = await fixture()
  await fs.mkdir(ledger.filename)
  await expect(readOverrideLedger(root)).rejects.toThrow(
    'Expected a regular file',
  )
})

it('does not track package.json overrides in the pnpm workspace ledger', async () => {
  const { ledger } = await fixture()
  expect(
    planLedgerUpdate(
      ledger,
      [{ ...owned, path: 'package.json', after: owned.value }],
      {},
    ),
  ).toBeUndefined()
})

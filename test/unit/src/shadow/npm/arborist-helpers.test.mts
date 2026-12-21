import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DiffAction } from '../../../../../src/shadow/npm/arborist/types.mts'
import {
  getAlertsMapFromArborist,
  getDetailsFromDiff,
} from '../../../../../src/shadow/npm/arborist-helpers.mts'

import type {
  ArboristInstance,
  Diff,
  NodeClass,
} from '../../../../../src/shadow/npm/arborist/types.mts'

const { mockGetAlertsMapFromPurls } = vi.hoisted(() => ({
  mockGetAlertsMapFromPurls: vi.fn(),
}))

vi.mock('../../../../../src/utils/alerts-map.mts', () => ({
  getAlertsMapFromPurls: mockGetAlertsMapFromPurls,
}))

function node(
  name: string,
  version: string,
  resolved = `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
): NodeClass {
  return {
    package: { name, version },
    resolved,
  } as NodeClass
}

function diff({
  action,
  actual,
  children = [],
  ideal,
  unchanged = [],
}: {
  action?: string
  actual?: NodeClass
  ideal?: NodeClass
  children?: Diff[]
  unchanged?: NodeClass[]
} = {}): Diff {
  return {
    action,
    actual,
    ideal,
    children,
    unchanged,
  } as Diff
}

describe('npm Arborist diff package selection', () => {
  it('returns no package details for a null diff', () => {
    expect(getDetailsFromDiff(null)).toEqual([])
  })

  it('rejects a cyclic diff instead of walking it indefinitely', () => {
    const children: Diff[] = []
    const cyclic = diff({ children })
    children.push(cyclic)
    expect(() => getDetailsFromDiff(cyclic)).toThrow(
      'Detected infinite loop while walking Arborist diff.',
    )
  })

  it('selects additions and version changes while attaching the existing node', () => {
    const added = node('added', '1.0.0')
    const old = node('changed', '1.0.0')
    const updated = node('changed', '2.0.0')
    const removed = node('removed', '1.0.0')
    const result = getDetailsFromDiff(
      diff({
        children: [
          diff({ action: DiffAction.add, ideal: added }),
          diff({ action: DiffAction.change, actual: old, ideal: updated }),
          diff({ action: DiffAction.remove, actual: removed }),
        ],
      }),
    )

    expect(result).toEqual([
      { node: added, existing: undefined },
      { node: updated, existing: old },
    ])
  })

  it('walks nested diff children and excludes same-version changes and unresolved nodes', () => {
    const nested = node('nested', '3.0.0')
    const same = node('same', '1.0.0')
    const unresolved = node('unresolved', '1.0.0', '')
    const result = getDetailsFromDiff(
      diff({
        children: [
          diff({
            action: DiffAction.add,
            ideal: node('root-child', '1.0.0'),
            children: [diff({ action: DiffAction.add, ideal: nested })],
          }),
          diff({ action: DiffAction.change, actual: same, ideal: same }),
          diff({ action: DiffAction.add, ideal: unresolved }),
        ],
      }),
    )

    expect(result.map(detail => detail.node.package.name)).toEqual([
      'root-child',
      'nested',
    ])
  })

  it('keeps registry packages by default and includes unknown origins when requested', () => {
    const registry = node('registry', '1.0.0')
    const git = node('git', '1.0.0', 'git+https://github.com/example/repo.git')
    const tree = diff({
      children: [
        diff({ action: DiffAction.add, ideal: registry }),
        diff({ action: DiffAction.add, ideal: git }),
      ],
    })

    expect(
      getDetailsFromDiff(tree, { filter: { unknownOrigin: false } }).map(
        detail => detail.node.package.name,
      ),
    ).toEqual(['registry'])
    expect(
      getDetailsFromDiff(tree, { filter: { unknownOrigin: true } }).map(
        detail => detail.node.package.name,
      ),
    ).toEqual(['registry', 'git'])
  })

  it('includes unchanged nodes only when requested and filters them by origin', () => {
    const registry = node('unchanged', '1.0.0')
    const git = node(
      'unchanged-git',
      '1.0.0',
      'git+https://github.com/example/repo.git',
    )
    const tree = diff({ unchanged: [registry, git] })

    expect(getDetailsFromDiff(tree)).toEqual([])
    expect(
      getDetailsFromDiff(tree, {
        filter: { existing: true, unknownOrigin: false },
      }),
    ).toEqual([{ node: registry, existing: registry }])
    expect(
      getDetailsFromDiff(tree, {
        filter: { existing: true, unknownOrigin: true },
      }).map(detail => detail.node.package.name),
    ).toEqual(['unchanged', 'unchanged-git'])
  })

  it('accepts added nodes without an old resolution and rejects changes with an unresolved old node', () => {
    const newPackage = node('new', '1.0.0')
    const result = getDetailsFromDiff(
      diff({
        children: [
          diff({ action: DiffAction.add, ideal: newPackage }),
          diff({
            action: DiffAction.change,
            actual: node('old', '1.0.0', ''),
            ideal: node('old', '2.0.0'),
          }),
        ],
      }),
    )
    expect(result).toEqual([{ node: newPackage, existing: undefined }])
  })
})

describe('npm Arborist alert lookup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetAlertsMapFromPurls.mockResolvedValue(new Map())
  })

  it('uses actual tree overrides before ideal tree and forwards normalized options', async () => {
    const actualOverrides = new Map([
      ['widget', { value: '2.0.0' }],
      ['shared', { value: '3.0.0' }],
    ])
    const idealOverrides = new Map([['widget', { value: '9.0.0' }]])
    const arb = {
      actualTree: { overrides: { children: actualOverrides } },
      idealTree: { overrides: { children: idealOverrides } },
      loadActual: vi.fn(),
    } as unknown as ArboristInstance
    const packageNode = {
      pkgid: 'widget@1.2.3',
      package: { name: 'widget', version: '1.2.3' },
    } as NodeClass

    await getAlertsMapFromArborist(arb, [{ node: packageNode }], {
      consolidate: true,
      nothrow: true,
      filter: { critical: true },
    })

    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      ['pkg:npm/widget@1.2.3'],
      expect.objectContaining({
        allowPublic: true,
        consolidate: true,
        nothrow: true,
        overrides: { widget: '2.0.0', shared: '3.0.0' },
        filter: { critical: true },
      }),
    )
    expect(arb.loadActual).not.toHaveBeenCalled()
  })

  it('falls back through ideal tree to loadActual when no existing trees are available', async () => {
    const loaded = {
      overrides: { children: new Map([['loaded', { value: '4.0.0' }]]) },
    }
    const loadActual = vi.fn().mockResolvedValue(loaded)
    const arb = { loadActual } as unknown as ArboristInstance

    await getAlertsMapFromArborist(arb, [])

    expect(loadActual).toHaveBeenCalledOnce()
    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ overrides: { loaded: '4.0.0' } }),
    )
  })

  it('uses ideal tree overrides when actual tree is absent', async () => {
    const arb = {
      idealTree: {
        overrides: { children: new Map([['ideal', { value: '5.0.0' }]]) },
      },
      loadActual: vi.fn(),
    } as unknown as ArboristInstance

    await getAlertsMapFromArborist(arb, [])

    expect(arb.loadActual).not.toHaveBeenCalled()
    expect(mockGetAlertsMapFromPurls).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ overrides: { ideal: '5.0.0' } }),
    )
  })
})

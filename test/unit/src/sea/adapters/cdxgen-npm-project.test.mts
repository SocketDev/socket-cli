import { describe, expect, it } from 'vitest'

import { validateCdxgenNpmProject } from '../../../../../src/sea/adapters/cdxgen-npm-project.mts'

const current = '1.0.0'
const installed = { version: current }
const emptyV1 = { lockfileVersion: 1, dependencies: {} }
const emptyV3 = { lockfileVersion: 3, packages: { '': {} } }

it.each([
  [null, emptyV1, 'Invalid package.json'],
  [{}, [], 'Malformed npm package-lock.json'],
  [{}, { lockfileVersion: 2 }, 'supports package-lock versions 1 and 3'],
  [{ workspaces: ['packages/*'] }, emptyV1, 'does not support workspaces'],
  [{ devDependencies: 'library' }, emptyV1, 'Invalid devDependencies'],
  [{ dependencies: { '@scope': current } }, emptyV1, 'Invalid package name'],
  [{ dependencies: { '': current } }, emptyV1, 'Invalid package name'],
  [
    { dependencies: { '@scope//name': current } },
    emptyV1,
    'Invalid package name',
  ],
  [
    { dependencies: { library: 'file:../library' } },
    emptyV3,
    'does not support local or workspace dependencies',
  ],
] as const)('rejects invalid project data (%#)', (manifest, lock, message) => {
  expect(() => validateCdxgenNpmProject(manifest, lock)).toThrow(message)
})

describe('package-lock v1', () => {
  it('resolves nested and ancestor dependencies and allows absent optional and peer entries', () => {
    const manifest = {
      dependencies: { application: current, 'optional-root': current },
      devDependencies: { tool: current },
      optionalDependencies: { 'optional-root': current },
      peerDependencies: { 'peer-root': current },
    }
    const lock = {
      lockfileVersion: 1,
      dependencies: {
        application: {
          ...installed,
          requires: {
            child: current,
            shared: current,
            optional: current,
            peer: current,
            platform: current,
          },
          _socketOptionalDependencies: ['optional'],
          _socketPeerDependencies: ['peer'],
          optionalDependencies: { platform: current },
          dependencies: {
            child: { ...installed, requires: { shared: current } },
          },
        },
        shared: installed,
        tool: installed,
      },
    }
    expect(() => validateCdxgenNpmProject(manifest, lock)).not.toThrow()
  })

  it('accepts an empty lockfile without a dependency map', () => {
    expect(() =>
      validateCdxgenNpmProject({}, { lockfileVersion: 1 }),
    ).not.toThrow()
  })

  it('rejects required root dependencies absent from the lockfile', () => {
    expect(() =>
      validateCdxgenNpmProject({ devDependencies: { tool: current } }, emptyV1),
    ).toThrow("missing required root devDependencies 'tool'")
  })

  it.each([
    [[], 'Malformed package-lock v1 dependencies map'],
    [
      { application: { ...installed, dependencies: [] } },
      'Malformed package-lock v1 dependencies.application.dependencies',
    ],
    [{ '@scope': installed }, 'Invalid package-lock v1 dependency name'],
    [{ library: null }, 'Malformed package-lock v1 dependency'],
    [{ library: { version: '' } }, 'Malformed package-lock v1 version'],
    [
      { library: { ...installed, _socketPeerDependencies: [7] } },
      'Malformed Synp dependency metadata',
    ],
    [
      { library: { ...installed, resolved: 'link:../library' } },
      'does not support local or linked lockfile entries',
    ],
    [
      { library: { ...installed, requires: [] } },
      'Malformed package-lock v1 requires map',
    ],
    [
      { library: { ...installed, requires: { shared: false } } },
      'Malformed package-lock v1 requirement spec',
    ],
    [
      { library: { ...installed, requires: { '@scope': current } } },
      'Invalid package-lock v1 requirement name',
    ],
    [
      { library: { ...installed, requires: { shared: current } } },
      "missing required 'shared' for 'library'",
    ],
  ] as const)(
    'rejects invalid locked dependency data (%#)',
    (dependencies, message) => {
      expect(() =>
        validateCdxgenNpmProject({}, { lockfileVersion: 1, dependencies }),
      ).toThrow(message)
    },
  )
})

describe('package-lock v3', () => {
  it('resolves packages from their own, ancestor, and root installation directories', () => {
    const manifest = {
      dependencies: { application: current, 'optional-root': current },
      devDependencies: { tool: current },
      optionalDependencies: { 'optional-root': current },
      peerDependencies: { 'peer-root': current },
    }
    const lock = {
      lockfileVersion: 3,
      packages: {
        '': manifest,
        'node_modules/application': {
          ...installed,
          dependencies: { parent: current, shared: current },
        },
        'node_modules/application/node_modules/parent': {
          ...installed,
          dependencies: { child: current, optional: current },
          optionalDependencies: { optional: current },
        },
        'node_modules/application/node_modules/parent/node_modules/child': {
          ...installed,
          dependencies: { parent: current },
        },
        'node_modules/shared': installed,
        'node_modules/tool': installed,
      },
    }
    expect(() => validateCdxgenNpmProject(manifest, lock)).not.toThrow()
  })

  it('rejects required root dependencies absent from the lockfile', () => {
    expect(() =>
      validateCdxgenNpmProject({ dependencies: { library: current } }, emptyV3),
    ).toThrow("missing required root dependencies 'library'")
  })

  it.each([
    [{}, 'Malformed package-lock v3 packages map'],
    [
      { '': {}, 'node_modules/library': null },
      'Malformed package-lock v3 record',
    ],
    [
      { '': {}, 'packages/library': installed },
      'Invalid package-lock v3 package path',
    ],
    [{ '': {}, 'node_modules/library': {} }, 'Missing package-lock v3 version'],
    [
      { '': {}, 'node_modules/library': { ...installed, link: true } },
      'does not support local or linked lockfile entries',
    ],
    [
      { '': { optionalDependencies: [] } },
      "Malformed package-lock v3 optionalDependencies map at '<root>'",
    ],
    [
      {
        '': {},
        'node_modules/library': {
          ...installed,
          dependencies: { shared: current },
        },
      },
      "missing required 'shared' at 'node_modules/library'",
    ],
  ] as const)(
    'rejects invalid locked dependency data (%#)',
    (packages, message) => {
      expect(() =>
        validateCdxgenNpmProject({}, { lockfileVersion: 3, packages }),
      ).toThrow(message)
    },
  )
})

import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  assertPackageContents,
  packageTarballPath,
  platformTarballPath,
} from '../../../../src/paths/package-contents.mts'

describe('release package contents', () => {
  it.each([
    'package/src/commands/optimize/packages/npm/array-includes/index.js',
    'package/bin/packages/npm/assert/package.json',
    'packages/npm/assert',
    'dist/types/commands/optimize/packages/npm/assert/index.d.ts',
    'package/dist/cli.js.map',
    'package/resources/optimize/hasown.tgz',
    'package/dist/types/commands/optimize/sea/catalog.d.mts',
    'dist/types/sea/paths/overrides.d.mts',
    'dist/types/cli.d.mts.map',
    'src/commands/login.mts',
    'package/external/blessed/README.md',
    'tools/cdxgen/data/templates/README.md',
  ])('rejects %s', file => {
    expect(() => assertPackageContents([file])).toThrow(file)
  })

  it('allows runtime assets, declarations, package docs, and license notices', () => {
    expect(() =>
      assertPackageContents([
        'package/README.md',
        'package/dist/packageurl-js/dist/index.js',
        'dist/packageurl-js',
        'package/dist/cli.js',
        'package/dist/types/cli.d.mts',
        'dist/init.gradle',
        'external/blessed/LICENSE',
        'tools/cdxgen/data/ecosystems.json',
        'tools/cdxgen/notices/NOTICE.md',
      ]),
    ).not.toThrow()
  })
})

describe('packageTarballPath', () => {
  it.each([
    ['socket', 'socket-2.1.1-rc.1.tgz'],
    ['@socketsecurity/cli', 'socketsecurity-cli-2.1.1-rc.1.tgz'],
  ])('builds the packed filename for %s', (name, filename) => {
    expect(packageTarballPath('dist', name, '2.1.1-rc.1')).toBe(
      path.join('dist', filename),
    )
  })
})

it('locates the native platform tarball under the runner temp directory', () => {
  expect(platformTarballPath('runner', '2.1.1-rc.1', 'win32-arm64')).toBe(
    path.join(
      'runner',
      'platform',
      'socketsecurity-socket-cli-win32-arm64-2.1.1-rc.1.tgz',
    ),
  )
})

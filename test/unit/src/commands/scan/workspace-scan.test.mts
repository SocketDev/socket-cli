import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  resolveWorkspaceScan,
  workspaceRepoName,
} from '../../../../../src/commands/scan/workspace-scan.mts'
import { getPackageFilesForScan } from '../../../../../src/utils/path-resolve.mts'

describe('workspace scan', () => {
  let temp: string
  let root: string

  beforeEach(async () => {
    temp = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'socket-workspace-test-')),
    )
    root = path.join(temp, 'repo')
    await Promise.all(
      ['[api]', 'a', 'lib,ui'].map(async dir => {
        await mkdir(path.join(root, dir), { recursive: true })
        await writeFile(path.join(root, dir, 'package.json'), '{}')
      }),
    )
  })
  afterEach(async () => {
    await rm(temp, { recursive: true, force: true })
  })

  it('combines literal directory names once and keeps separate repository histories', async () => {
    const flags = {
      subPath: ['./[api]', '[api]/', 'lib,ui'],
      workspaceName: 'web',
    }
    const scope = resolveWorkspaceScan(flags, root)!
    expect(scope.targets).toEqual(['[api]', 'lib,ui'])
    expect(workspaceRepoName('shop', scope)).toBe('shop-web')
    expect(
      workspaceRepoName(
        'shop',
        resolveWorkspaceScan({ ...flags, workspaceName: 'other' }, root),
      ),
    ).toBe('shop-other')
    expect(workspaceRepoName('shop', resolveWorkspaceScan({}, root))).toBe(
      'shop',
    )
    const files = await getPackageFilesForScan(
      scope.targets,
      { npm: { manifest: { pattern: 'package.json' } } },
      { cwd: root, literalPaths: true },
    )
    expect(files.map(file => path.resolve(file)).sort()).toEqual(
      ['[api]', 'lib,ui'].map(dir => path.join(root, dir, 'package.json')),
    )
    expect(
      resolveWorkspaceScan({ ...flags, subPath: ['.'] }, root)?.targets,
    ).toEqual(['.'])
  })

  it('discovers canonical generated files through a symlinked checkout and honors its ignores', async () => {
    const alias = path.join(temp, 'checkout')
    await symlink(root, alias, 'junction')
    const generated = path.join(root, '[api]', 'gradle.socket.facts.json')
    await writeFile(generated, '{}')
    const supported = { socket: { facts: { pattern: '*.socket.facts.json' } } }
    const options = { cwd: alias, literalPaths: true }
    const files = await getPackageFilesForScan([generated], supported, options)
    expect(files.map(file => path.resolve(file))).toEqual([
      path.join(alias, '[api]', 'gradle.socket.facts.json'),
    ])
    await expect(
      getPackageFilesForScan([generated], supported, {
        ...options,
        additionalIgnores: ['*/gradle.socket.facts.json'],
      }),
    ).resolves.toEqual([])
  })

  it('skips a manifest linked from another workspace', async () => {
    const linked = path.join(root, 'a', 'package-lock.json')
    await symlink(path.join(root, 'lib,ui', 'package.json'), linked, 'file')
    const files = await getPackageFilesForScan(
      ['a'],
      { npm: { manifest: { pattern: 'package*.json' } } },
      { cwd: root, literalPaths: true },
    )
    expect(files.map(file => path.resolve(file))).toEqual([
      path.join(root, 'a', 'package.json'),
    ])
  })

  it.each([
    { subPath: ['a'] },
    { workspaceName: 'app' },
    { subPath: ['a'], workspaceName: ' ' },
    { subPath: ['a'], workspaceName: 'org/app' },
    { subPath: ['../repo'], workspaceName: 'app' },
    { subPath: ['missing'], workspaceName: 'app' },
    { subPath: ['a/package.json'], workspaceName: 'app' },
  ])('rejects an invalid scope %j', flags => {
    expect(() => resolveWorkspaceScan(flags, root)).toThrow(
      /--(?:sub-path|workspace-name)/u,
    )
  })

  it('rejects absolute paths and escaping symlinks and skips links within the walk', async () => {
    const outside = path.join(temp, 'outside')
    await mkdir(outside)
    await writeFile(path.join(outside, 'package.json'), '{}')
    await symlink(outside, path.join(root, 'a', 'linked'), 'junction')
    for (const subPath of [[root], ['a/linked']]) {
      expect(() =>
        resolveWorkspaceScan({ subPath, workspaceName: 'app' }, root),
      ).toThrow('--sub-path')
    }
    const files = await getPackageFilesForScan(
      ['a'],
      { npm: { manifest: { pattern: 'package.json' } } },
      { cwd: root, literalPaths: true },
    )
    expect(files.map(file => path.resolve(file))).toEqual([
      path.join(root, 'a', 'package.json'),
    ])
  })
})

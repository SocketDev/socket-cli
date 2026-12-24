import fs, { lstatSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  checkSocketJsonPathInside,
  isPathInsideDir,
  isPathOutsideBase,
} from '../../../../src/utils/socket-json-paths.mts'

vi.mock(import('node:fs'), async original => {
  const fs = await original()
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) }
})

describe('isPathOutsideBase', () => {
  it.each([
    '..',
    '../file.json',
    '..\\file.json',
    '../dir\\file.json',
    '..\\dir/file.json',
    '/dir/file.json',
    'C:\\dir\\file.json',
    'C:/dir/file.json',
    '\\\\server\\share\\file.json',
  ])('rejects %s', relative => {
    expect(isPathOutsideBase(relative)).toBe(true)
  })

  it.each(['', '.', '..example', '..example/file.json', 'dir\\file.json'])(
    'keeps %s inside the base',
    relative => {
      expect(isPathOutsideBase(relative)).toBe(false)
    },
  )
})

describe('keeping socket.json paths inside the project', () => {
  let root = ''
  let project = ''

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-json-paths-'))
    project = path.join(root, 'project')
    fs.mkdirSync(project)
  })

  afterEach(() => {
    fs.rmSync(root, { force: true, recursive: true })
  })

  it('accepts the project dir and files below it, existing or not', () => {
    expect(isPathInsideDir(project, project)).toBe(true)
    expect(
      isPathInsideDir(project, path.join(project, 'requirements.txt')),
    ).toBe(true)
    expect(
      isPathInsideDir(project, path.join(project, 'not', 'yet', 'here.txt')),
    ).toBe(true)
    expect(isPathInsideDir(project, path.join(project, '..foo'))).toBe(true)
  })

  it('rejects parent and absolute paths outside the project', () => {
    expect(isPathInsideDir(project, root)).toBe(false)
    expect(
      isPathInsideDir(
        project,
        path.resolve(project, '../outside/sentinel.txt'),
      ),
    ).toBe(false)
    expect(isPathInsideDir(project, path.join(root, 'project-sibling'))).toBe(
      false,
    )
  })

  it('refuses a target when its filesystem root is missing', () => {
    const volume = path.parse(root).root
    const probe = vi.mocked(lstatSync)
    const real = probe.getMockImplementation()!
    probe.mockImplementation((file, options) =>
      file === volume ? undefined : real(file, options),
    )
    try {
      expect(
        isPathInsideDir(
          project,
          path.join(volume, 'absent-volume', 'report.json'),
        ),
      ).toBe(false)
      expect(probe).toHaveBeenCalledWith(volume, { throwIfNoEntry: false })
    } finally {
      probe.mockClear()
      probe.mockImplementation(real)
    }
  })

  it('rejects a path that leaves through a linked parent dir', () => {
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(project, 'linked'), 'junction')

    expect(
      isPathInsideDir(project, path.join(project, 'linked', 'sentinel.txt')),
    ).toBe(false)
  })

  it('accepts a new file through an in-project linked directory', () => {
    const target = path.join(project, 'generated')
    const linked = path.join(project, 'linked')
    fs.mkdirSync(target)
    fs.symlinkSync(target, linked, 'junction')

    expect(isPathInsideDir(project, path.join(linked, 'new.txt'))).toBe(true)
  })

  it('accepts a project reached through a linked path', () => {
    const linkedProject = path.join(root, 'linked-project')
    fs.symlinkSync(project, linkedProject, 'junction')

    expect(
      isPathInsideDir(linkedProject, path.join(project, 'requirements.txt')),
    ).toBe(true)
  })

  it('refuses an unresolved link to an absent in-project directory', () => {
    const unresolved = path.join(project, 'linked')
    fs.symlinkSync(path.join(project, 'missing'), unresolved, 'junction')

    expect(isPathInsideDir(project, unresolved)).toBe(false)
  })

  it('refuses paths that cannot be resolved against the filesystem', () => {
    const file = path.join(project, 'file.txt')
    fs.writeFileSync(file, '')
    const probe = vi.mocked(lstatSync)
    const real = probe.getMockImplementation()!
    probe.mockImplementation((filePath, options) =>
      filePath === path.join(file, 'child.txt')
        ? undefined
        : real(filePath, options),
    )
    const missingProject = path.join(root, 'missing-project')

    expect(isPathInsideDir(project, path.join(file, 'child.txt'))).toBe(false)
    expect(
      isPathInsideDir(missingProject, path.join(missingProject, 'child.txt')),
    ).toBe(false)
    probe.mockImplementation(real)
  })

  it('names the setting and the command-line override when refusing', () => {
    const result = checkSocketJsonPathInside({
      cwd: project,
      flag: '--out',
      resolved: path.resolve(project, '../outside/sentinel.txt'),
      setting: 'defaults.manifest.conda.outfile',
      value: '../outside/sentinel.txt',
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.cause).toContain('defaults.manifest.conda.outfile')
      expect(result.cause).toContain('Pass a trusted path with --out')
    }
  })

  it('gives in-project advice for an implicit path without an override flag', () => {
    const resolved = path.join(root, 'example.txt')
    const result = checkSocketJsonPathInside({
      cwd: project,
      resolved,
      value: resolved,
    })

    expect(result).toMatchObject({
      ok: false,
      message: 'Refused a manifest path',
      cause: expect.stringContaining('Choose a path inside the project.'),
    })
  })

  it('returns the resolved path when it stays inside', () => {
    const resolved = path.join(project, 'requirements.txt')

    expect(
      checkSocketJsonPathInside({
        cwd: project,
        flag: '--out',
        resolved,
        setting: 'defaults.manifest.conda.outfile',
        value: 'requirements.txt',
      }),
    ).toEqual({ ok: true, data: resolved })
  })
})

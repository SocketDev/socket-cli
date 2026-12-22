import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  findSocketJsonUp,
  getDefaultSocketJson,
  mergeBuildToolDefaults,
  mergeSocketJsonChain,
  writeSocketJson as persistSocketJson,
  readOrDefaultSocketJson,
  readOrDefaultSocketJsonUp,
  readSocketJson,
  readSocketJsonChain,
  readSocketJsonSync,
} from '../../../../src/utils/socket-json.mts'

import type { SocketJson } from '../../../../src/utils/socket-json.mts'

async function writeSocketJson(dir: string, data: unknown): Promise<void> {
  await fs.writeFile(
    path.join(dir, 'socket.json'),
    JSON.stringify(data),
    'utf8',
  )
}

function mavenConfig(sockJson: SocketJson) {
  return sockJson.defaults?.manifest?.maven
}

function readSocketJsonCascade(dir: string): SocketJson {
  return mergeSocketJsonChain(readSocketJsonChain(dir))
}

describe('readSocketJsonChain and mergeSocketJsonChain', () => {
  let root = ''

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'socket-json-cascade-'))
    await writeSocketJson(root, {
      version: 1,
      defaults: {
        manifest: {
          maven: { bin: 'mvn', excludeConfigs: 'root-exclude' },
        },
      },
    })
  })
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('reads the socket.json of every directory above, however far up', async () => {
    const buildRoot = path.join(root, 'workspace', 'project')
    await fs.mkdir(buildRoot, { recursive: true })

    expect(mavenConfig(readSocketJsonCascade(buildRoot))).toEqual({
      bin: 'mvn',
      excludeConfigs: 'root-exclude',
    })
  })

  it("merges the build root's own socket.json over the ones above instead of replacing them", async () => {
    const buildRoot = path.join(root, 'project')
    await fs.mkdir(buildRoot, { recursive: true })
    await writeSocketJson(buildRoot, {
      version: 1,
      defaults: { manifest: { maven: { javaHome: '/opt/jdk-11' } } },
    })

    expect(mavenConfig(readSocketJsonCascade(buildRoot))).toEqual({
      bin: 'mvn',
      excludeConfigs: 'root-exclude',
      javaHome: '/opt/jdk-11',
    })
  })

  it('does not touch an ecosystem the override never mentions', async () => {
    await writeSocketJson(root, {
      version: 1,
      defaults: {
        manifest: {
          gradle: { bin: './gradlew' },
          maven: { bin: 'mvn' },
        },
      },
    })
    const buildRoot = path.join(root, 'project')
    await fs.mkdir(buildRoot, { recursive: true })
    await writeSocketJson(buildRoot, {
      version: 1,
      defaults: { manifest: { maven: { javaHome: '/opt/jdk-11' } } },
    })

    expect(readSocketJsonCascade(buildRoot).defaults?.manifest?.gradle).toEqual(
      { bin: './gradlew' },
    )
  })

  it('cascades multiple levels, nearest-to-dir winning per field', async () => {
    const workspace = path.join(root, 'workspace')
    const buildRoot = path.join(workspace, 'project')
    await fs.mkdir(buildRoot, { recursive: true })
    await writeSocketJson(workspace, {
      version: 1,
      defaults: {
        manifest: {
          maven: {
            excludeConfigs: 'workspace-exclude',
            includeConfigs: 'workspace-include',
          },
        },
      },
    })
    await writeSocketJson(buildRoot, {
      version: 1,
      defaults: { manifest: { maven: { javaHome: '/opt/jdk-11' } } },
    })

    expect(mavenConfig(readSocketJsonCascade(buildRoot))).toEqual({
      // From root, untouched by either override.
      bin: 'mvn',
      // Workspace overrides root; project doesn't mention it.
      excludeConfigs: 'workspace-exclude',
      // From workspace only.
      includeConfigs: 'workspace-include',
      // From the nearest file only.
      javaHome: '/opt/jdk-11',
    })
  })

  it('treats an explicit null as clearing an inherited value, not restating it', async () => {
    const buildRoot = path.join(root, 'project')
    await fs.mkdir(buildRoot, { recursive: true })
    await writeSocketJson(buildRoot, {
      version: 1,
      defaults: { manifest: { maven: { excludeConfigs: null } } },
    })

    expect(mavenConfig(readSocketJsonCascade(buildRoot))).toEqual({
      bin: 'mvn',
      excludeConfigs: null,
    })
  })

  it("cascades a build tool's reachability field by field", async () => {
    await writeSocketJson(root, {
      version: 1,
      defaults: {
        manifest: {
          dotnet: { reachability: { build: 'compile', runtimeVersion: '8.0' } },
          maven: { reachability: { build: 'compile', javaHome: '/jdk-17' } },
        },
      },
    })
    const buildRoot = path.join(root, 'project')
    await fs.mkdir(buildRoot, { recursive: true })
    await writeSocketJson(buildRoot, {
      version: 1,
      defaults: {
        manifest: {
          dotnet: { reachability: { runtimeVersion: null } },
          maven: { reachability: { build: 'none' } },
        },
      },
    })

    const manifest = readSocketJsonCascade(buildRoot).defaults?.manifest
    expect(manifest?.maven?.reachability).toEqual({
      build: 'none',
      javaHome: '/jdk-17',
    })
    expect(manifest?.dotnet?.reachability).toEqual({
      build: 'compile',
      runtimeVersion: null,
    })
  })

  it('reads a socket.json whatever its reachability settings hold', async () => {
    await writeSocketJson(root, {
      version: 1,
      defaults: {
        manifest: {
          dotnet: { reachability: { runtimeVersion: 'net8.0' } },
          maven: { bin: 'mvn', reachability: 'compile' },
        },
      },
    })

    expect(mavenConfig(readOrDefaultSocketJson(root))?.bin).toBe('mvn')
    expect(mavenConfig(readSocketJsonCascade(root))?.reachability).toBe(
      'compile',
    )
  })
})

describe('socket.json read and write outcomes', () => {
  let root = ''

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'socket-json-read-write-'))
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('returns the default config when the file is missing or contains JSON null', async () => {
    expect(readOrDefaultSocketJson(root)).toEqual(getDefaultSocketJson())
    await writeSocketJson(root, null as unknown as SocketJson)
    expect(await readSocketJson(root)).toEqual({
      ok: true,
      data: getDefaultSocketJson(),
    })
  })

  it('reports malformed JSON or falls back when default-on-error is requested', async () => {
    await fs.writeFile(path.join(root, 'socket.json'), '{ invalid', 'utf8')

    await expect(readSocketJson(root)).resolves.toMatchObject({
      ok: false,
      message: 'Failed to parse socket.json',
    })
    await expect(readSocketJson(root, true)).resolves.toEqual({
      ok: true,
      data: getDefaultSocketJson(),
    })
    expect(readSocketJsonSync(root)).toMatchObject({
      ok: false,
      message: 'Failed to parse socket.json',
    })
    expect(readSocketJsonSync(root, true)).toEqual({
      ok: true,
      data: getDefaultSocketJson(),
    })
  })

  it('reports read failures or returns the default when default-on-error is requested', async () => {
    const socketJsonPath = path.join(root, 'socket.json')
    await fs.mkdir(socketJsonPath)
    const asyncRead = vi
      .spyOn(fs, 'readFile')
      .mockRejectedValue(
        Object.assign(new Error('read denied'), { code: 'EACCES' }),
      )
    const syncRead = vi
      .spyOn({ readFileSync }, 'readFileSync')
      .mockImplementation(() => {
        throw Object.assign(new Error('read denied'), { code: 'EACCES' })
      })

    try {
      await expect(readSocketJson(root)).resolves.toMatchObject({
        ok: false,
        message: 'Failed to read socket.json',
      })
      await expect(readSocketJson(root, true)).resolves.toEqual({
        ok: true,
        data: getDefaultSocketJson(),
      })
      expect(readSocketJsonSync(root)).toMatchObject({
        ok: false,
        message: 'Failed to read socket.json',
      })
      expect(readSocketJsonSync(root, true)).toEqual({
        ok: true,
        data: getDefaultSocketJson(),
      })
    } finally {
      asyncRead.mockRestore()
      syncRead.mockRestore()
    }
  })

  it('refuses to write through a socket.json symlink', async () => {
    const outsideDir = await fs.mkdtemp(path.join(tmpdir(), 'socket-json-out-'))
    const outside = path.join(outsideDir, 'settings.json')
    try {
      await fs.writeFile(outside, '{"keep":true}\n', 'utf8')
      await fs.symlink(outside, path.join(root, 'socket.json'))
      const result = await persistSocketJson(root, getDefaultSocketJson())
      expect(result).toMatchObject({
        ok: false,
        message: 'Refusing to write socket.json',
      })
      expect(readFileSync(outside, 'utf8')).toBe('{"keep":true}\n')
    } finally {
      await fs.rm(outsideDir, { force: true, recursive: true })
    }
  })

  it('leaves a hard-linked config and its other name alone', async () => {
    const config = path.join(root, 'socket.json')
    const other = path.join(root, 'shared.json')
    await fs.writeFile(other, '{"keep":true}')
    await fs.link(other, config)
    await expect(
      persistSocketJson(root, getDefaultSocketJson()),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Refusing to write socket.json',
    })
    expect(await fs.readFile(other, 'utf8')).toBe('{"keep":true}')
    expect(await fs.readFile(config, 'utf8')).toBe('{"keep":true}')
  })

  it('keeps both files intact when the opened file does not match', async () => {
    const original = path.join(root, 'socket.json')
    const other = path.join(root, 'other.json')
    await fs.writeFile(original, '{"version":1}')
    await fs.writeFile(other, '{"keep":true}')
    const differentHandle = await fs.open(other, 'r+')
    const open = vi.spyOn(fs, 'open').mockResolvedValueOnce(differentHandle)
    try {
      await expect(
        persistSocketJson(root, getDefaultSocketJson()),
      ).resolves.toMatchObject({
        ok: false,
        message: 'Refusing to write socket.json',
      })
      expect(await fs.readFile(original, 'utf8')).toBe('{"version":1}')
      expect(await fs.readFile(other, 'utf8')).toBe('{"keep":true}')
    } finally {
      open.mockRestore()
    }
  })

  it('writes and replaces a regular socket.json', async () => {
    await writeSocketJson(root, { version: 1, old: true })
    await expect(
      persistSocketJson(root, { version: 2 } as SocketJson),
    ).resolves.toEqual({ ok: true, data: undefined })
    expect(readFileSync(path.join(root, 'socket.json'), 'utf8')).toBe(
      '{\n  "version": 2\n}\n',
    )
  })

  it('returns defaults for a missing file, reads saved data, and handles a null config', async () => {
    const defaults = getDefaultSocketJson()
    await expect(readSocketJson(root)).resolves.toEqual({
      ok: true,
      data: defaults,
    })
    await expect(readOrDefaultSocketJsonUp(root)).resolves.toEqual(defaults)
    await writeSocketJson(root, { version: 2 })
    await expect(readSocketJson(root)).resolves.toEqual({
      ok: true,
      data: { version: 2 },
    })
    await writeSocketJson(root, null)
    expect(readSocketJsonSync(root)).toEqual({ ok: true, data: defaults })
  })

  it('keeps inherited Bazel and Conda options when a project overrides one field', async () => {
    const project = path.join(root, 'project')
    await fs.mkdir(project)
    await writeSocketJson(root, {
      defaults: {
        manifest: {
          bazel: { bin: 'custom-bazel', verbose: true },
          conda: { infile: 'env.yml', verbose: true },
        },
      },
    })
    await writeSocketJson(project, {
      defaults: {
        manifest: { bazel: { verbose: false }, conda: { verbose: false } },
      },
    })
    expect(readSocketJsonCascade(project).defaults?.manifest).toMatchObject({
      bazel: { bin: 'custom-bazel', verbose: false },
      conda: { infile: 'env.yml', verbose: false },
    })
  })

  it('writes formatted JSON and returns a failure for circular config values', async () => {
    const config = { version: 1 } as SocketJson
    await expect(persistSocketJson(root, config)).resolves.toEqual({
      ok: true,
      data: undefined,
    })
    expect(await fs.readFile(path.join(root, 'socket.json'), 'utf8')).toBe(
      `${JSON.stringify(config, null, 2)}\n`,
    )

    const circular: Record<string, unknown> = {}
    circular['self'] = circular
    await expect(
      persistSocketJson(root, circular as SocketJson),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Failed to serialize to JSON',
    })
  })

  it('finds the nearest parent config and falls back when that config is invalid', async () => {
    const project = path.join(root, 'workspace', 'project')
    await fs.mkdir(project, { recursive: true })
    await writeSocketJson(root, { version: 2 })

    await expect(findSocketJsonUp(project)).resolves.toBe(
      path.join(root, 'socket.json'),
    )
    await expect(readOrDefaultSocketJsonUp(project)).resolves.toEqual({
      version: 2,
    })

    await fs.writeFile(path.join(root, 'socket.json'), '{ invalid', 'utf8')
    await expect(readOrDefaultSocketJsonUp(project)).resolves.toEqual(
      getDefaultSocketJson(),
    )
  })

  it('merges nested tool defaults while replacing scalar overrides', () => {
    expect(
      mergeBuildToolDefaults(
        { bin: 'mvn', reachability: { build: 'compile', javaHome: '/jdk' } },
        { reachability: { build: 'none' }, excludeConfigs: 'test' },
      ),
    ).toEqual({
      bin: 'mvn',
      reachability: { build: 'none', javaHome: '/jdk' },
      excludeConfigs: 'test',
    })
  })
})

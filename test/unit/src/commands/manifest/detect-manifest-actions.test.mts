import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  detectManifestActions,
  findDotnetEntries,
} from '../../../../../src/commands/manifest/detect-manifest-actions.mts'

import type { SocketJson } from '../../../../../src/utils/socket-json.mts'

let cwd: string

beforeEach(() => {
  cwd = mkdtempSync(path.join(os.tmpdir(), 'detect-manifest-'))
})

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
})

function touch(dir: string, name: string): void {
  writeFileSync(path.join(dir, name), '')
}

it('finds no .NET entries when the directory is missing', () => {
  expect(findDotnetEntries(path.join(cwd, 'missing'))).toEqual([])
})

it('runs only the generators for included ecosystems in a mixed workspace', async () => {
  for (const file of [
    'MODULE.bazel',
    'build.gradle',
    'build.sbt',
    'pom.xml',
    'App.csproj',
    'environment.yml',
  ]) {
    touch(cwd, file)
  }
  const jvm = await detectManifestActions(null, cwd, ['nuget', 'pypi'])
  expect(jvm).toMatchObject({
    bazel: true,
    gradle: true,
    sbt: true,
    maven: true,
    dotnet: false,
    conda: false,
    count: 4,
  })
  const others = await detectManifestActions(null, cwd, ['maven'])
  expect(others).toMatchObject({
    bazel: false,
    gradle: false,
    sbt: false,
    maven: false,
    dotnet: true,
    conda: true,
    count: 2,
  })
})

describe('detectManifestActions — bazel detector', () => {
  it('counts only enabled generators in a mixed Maven and sbt workspace', async () => {
    touch(cwd, 'MODULE.bazel')
    touch(cwd, 'pom.xml')
    touch(cwd, 'build.sbt')
    const settings = {
      defaults: {
        manifest: { maven: { disabled: true }, sbt: { disabled: true } },
      },
    } as SocketJson
    await expect(detectManifestActions(settings, cwd)).resolves.toMatchObject({
      bazel: true,
      count: 1,
      maven: false,
      sbt: false,
    })
  })

  it('skips bazel when defaults.manifest.bazel.disabled is true', async () => {
    touch(cwd, 'MODULE.bazel')
    const result = await detectManifestActions(
      {
        defaults: { manifest: { bazel: { disabled: true } } },
      } as SocketJson,
      cwd,
    )
    expect(result.bazel).toBe(false)
    expect(result.count).toBe(0)
  })

  it('detects MODULE.bazel', async () => {
    touch(cwd, 'MODULE.bazel')
    const result = await detectManifestActions(null, cwd)
    expect(result.bazel).toBe(true)
    expect(result.count).toBe(1)
  })

  it('detects WORKSPACE', async () => {
    touch(cwd, 'WORKSPACE')
    const result = await detectManifestActions(null, cwd)
    expect(result.bazel).toBe(true)
  })

  it('detects WORKSPACE.bazel', async () => {
    touch(cwd, 'WORKSPACE.bazel')
    const result = await detectManifestActions(null, cwd)
    expect(result.bazel).toBe(true)
  })

  it('does not detect bazel when no marker present', async () => {
    const result = await detectManifestActions(null, cwd)
    expect(result.bazel).toBe(false)
    expect(result.count).toBe(0)
  })

  it('co-detects bazel and gradle when both markers are present', async () => {
    touch(cwd, 'MODULE.bazel')
    touch(cwd, 'build.gradle')
    const result = await detectManifestActions(null, cwd)
    expect(result.bazel).toBe(true)
    expect(result.gradle).toBe(true)
    expect(result.count).toBe(2)
  })
})

describe('detectManifestActions — gradle detector', () => {
  it('detects build.gradle', async () => {
    touch(cwd, 'build.gradle')
    const result = await detectManifestActions(null, cwd)
    expect(result.gradle).toBe(true)
    expect(result.count).toBe(1)
  })

  it('detects build.gradle.kts', async () => {
    touch(cwd, 'build.gradle.kts')
    const result = await detectManifestActions(null, cwd)
    expect(result.gradle).toBe(true)
    expect(result.count).toBe(1)
  })

  it('detects settings.gradle', async () => {
    touch(cwd, 'settings.gradle')
    const result = await detectManifestActions(null, cwd)
    expect(result.gradle).toBe(true)
    expect(result.count).toBe(1)
  })

  it('detects a settings-only Kotlin-DSL root (settings.gradle.kts, no build.gradle)', async () => {
    touch(cwd, 'settings.gradle.kts')
    touch(cwd, 'gradlew')
    const result = await detectManifestActions(null, cwd)
    expect(result.gradle).toBe(true)
  })

  it('detects a wrapper-less gradle project (build.gradle, no gradlew)', async () => {
    touch(cwd, 'build.gradle')
    const result = await detectManifestActions(null, cwd)
    expect(result.gradle).toBe(true)
  })

  it('does not detect gradle from a gradlew wrapper alone', async () => {
    touch(cwd, 'gradlew')
    const result = await detectManifestActions(null, cwd)
    expect(result.gradle).toBe(false)
    expect(result.count).toBe(0)
  })

  it('skips gradle when defaults.manifest.gradle.disabled is true', async () => {
    touch(cwd, 'build.gradle')
    const result = await detectManifestActions(
      {
        defaults: { manifest: { gradle: { disabled: true } } },
      } as SocketJson,
      cwd,
    )
    expect(result.gradle).toBe(false)
    expect(result.count).toBe(0)
  })
})

describe('detectManifestActions — conda detector', () => {
  it('detects environment.yml and reports it as the conda file', async () => {
    touch(cwd, 'environment.yml')
    const result = await detectManifestActions(null, cwd)
    expect(result.conda).toBe(true)
    expect(result.condaFile).toBe('environment.yml')
    expect(result.count).toBe(1)
  })

  it('detects environment.yaml and reports it as the conda file', async () => {
    touch(cwd, 'environment.yaml')
    const result = await detectManifestActions(null, cwd)
    expect(result.conda).toBe(true)
    expect(result.condaFile).toBe('environment.yaml')
    expect(result.count).toBe(1)
  })

  it('prefers environment.yml when both spellings exist', async () => {
    touch(cwd, 'environment.yaml')
    touch(cwd, 'environment.yml')
    const result = await detectManifestActions(null, cwd)
    expect(result.condaFile).toBe('environment.yml')
    expect(result.count).toBe(1)
  })

  it('reports no conda file when neither spelling exists', async () => {
    const result = await detectManifestActions(null, cwd)
    expect(result.conda).toBe(false)
    expect(result.condaFile).toBe('')
  })

  it('skips conda when defaults.manifest.conda.disabled is true', async () => {
    touch(cwd, 'environment.yaml')
    const result = await detectManifestActions(
      {
        defaults: { manifest: { conda: { disabled: true } } },
      } as SocketJson,
      cwd,
    )
    expect(result.conda).toBe(false)
    expect(result.condaFile).toBe('')
    expect(result.count).toBe(0)
  })
})

describe('detectManifestActions — dotnet detector', () => {
  it.each([
    'App.sln',
    'App.slnx',
    'App.csproj',
    'App.fsproj',
    'App.vbproj',
    'APP.SLN',
  ])('detects %s', async name => {
    touch(cwd, name)
    expect((await detectManifestActions(null, cwd)).dotnet).toBe(true)
  })

  it('ignores a solution filter, other files and directories named like projects', async () => {
    touch(cwd, 'App.slnf')
    touch(cwd, 'App.sqlproj')
    mkdirSync(path.join(cwd, 'Lib.csproj'))
    expect((await detectManifestActions(null, cwd)).dotnet).toBe(false)
  })

  it('skips dotnet when defaults.manifest.dotnet.disabled is true', async () => {
    touch(cwd, 'App.sln')
    const sockJson = {
      defaults: { manifest: { dotnet: { disabled: true } } },
    } as SocketJson
    expect((await detectManifestActions(sockJson, cwd)).dotnet).toBe(false)
  })

  it('lists solutions before projects, each sorted by name', () => {
    for (const name of [
      'b.csproj',
      'A.vbproj',
      'Z.sln',
      'M.slnx',
      'notes.txt',
    ]) {
      touch(cwd, name)
    }
    expect(findDotnetEntries(cwd)).toEqual([
      'M.slnx',
      'Z.sln',
      'A.vbproj',
      'b.csproj',
    ])
  })
})

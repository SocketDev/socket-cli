import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveBuildToolBin } from '../../../../../../src/commands/manifest/scripts/build-tool.mts'

describe('Gradle launcher selection', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'gradle-launcher-'))
    await writeFile(path.join(root, 'gradlew'), '', { mode: 0o755 })
    vi.stubEnv('SOCKET_CLI_GRADLE_PATH', undefined)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it('uses the project wrapper unless an explicit binary is selected', () => {
    expect(resolveBuildToolBin('gradle', root)).toBe('./gradlew')
    expect(resolveBuildToolBin('gradle', root, 'custom-gradle')).toBe(
      'custom-gradle',
    )
  })

  it('requires a configured executable in standalone mode even when a wrapper exists', () => {
    expect(() => resolveBuildToolBin('gradle', root, undefined, true)).toThrow(
      'without SOCKET_CLI_GRADLE_PATH',
    )
    vi.stubEnv('SOCKET_CLI_GRADLE_PATH', '.')
    expect(() => resolveBuildToolBin('gradle', root, undefined, true)).toThrow(
      'must point to a regular executable file',
    )
    vi.stubEnv('SOCKET_CLI_GRADLE_PATH', './gradlew')
    expect(resolveBuildToolBin('gradle', root, undefined, true)).toBe(
      path.join(root, 'gradlew'),
    )
  })
})

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createNativeTerminalFixture,
  nativeFixturePathReplacements,
  nativeSpawnEnvironment,
  readNativeTestEnvironment,
} from '../../../../../scripts/test/native/harness.mts'

const temporaryDirectories: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map(directory => rm(directory, { recursive: true, force: true })),
  )
})

const makeStage = async (): Promise<string> => {
  const stage = await mkdtemp(
    path.join(process.env['RUNNER_TEMP'] ?? os.tmpdir(), 'sn-'),
  )
  temporaryDirectories.push(stage)
  return stage
}

describe('native CLI harness utilities', () => {
  it('validates native runner environment lazily', async () => {
    expect(() => readNativeTestEnvironment({})).toThrow(/CLI and Node versions/)
    vi.stubEnv('SOCKET_CLI_NATIVE_TEST_BINARY', '')
    vi.stubEnv('SOCKET_CLI_NATIVE_TEST_NODE_VERSION', '')
    vi.stubEnv('SOCKET_CLI_NATIVE_TEST_STAGE', '')
    await expect(
      import('../../../../../scripts/test/native/harness.mts').then(
        ({ captureFlow }) =>
          captureFlow({
            flow: 'missing-env',
            args: [],
            expectedText: '',
            exitCode: 0,
          }),
      ),
    ).rejects.toThrow(/CLI and Node versions/)
  })

  it('reads runner values and keeps Socket config override precedence explicit', () => {
    expect(
      readNativeTestEnvironment({
        SOCKET_CLI_NATIVE_TEST_BINARY: '/tmp/socket',
        SOCKET_CLI_NATIVE_TEST_NODE_VERSION: '26.13.0',
        SOCKET_CLI_NATIVE_TEST_STAGE: '/tmp/stage',
        SOCKET_CLI_NATIVE_TEST_VERSION: '2.1.1-rc.10',
      }),
    ).toEqual({
      appVersion: '2.1.1-rc.10',
      binary: '/tmp/socket',
      nodeVersion: '26.13.0',
      stage: '/tmp/stage',
    })
    expect(nativeSpawnEnvironment(['--help'])).toEqual({
      NO_COLOR: '',
      CI: '1',
      TERM: 'xterm-256color',
      SOCKET_CLI_CONFIG: '{}',
    })
    expect(nativeSpawnEnvironment(['--config', '{}'])).toEqual({
      NO_COLOR: '',
      CI: '1',
      TERM: 'xterm-256color',
    })
    expect(
      nativeSpawnEnvironment(['--help'], {
        CI: '0',
        SOCKET_CLI_CONFIG: 'explicit',
        TERM: 'xterm',
      }),
    ).toEqual({
      NO_COLOR: '',
      CI: '0',
      TERM: 'xterm',
      SOCKET_CLI_CONFIG: 'explicit',
    })
  })

  it('normalizes full socket.json paths before shorter fixture prefixes', () => {
    const posixPaths = nativeFixturePathReplacements(
      '/tmp/stage/f',
      '/private/tmp/stage/f',
    )
    expect(posixPaths).toContainEqual({
      search: '/tmp/stage/f/socket.json',
      replacement: '<NATIVE_FIXTURE>/socket.json',
    })
    expect(posixPaths).toContainEqual({
      search: '/private/tmp/stage/f',
      replacement: '<NATIVE_FIXTURE>',
    })
    const windowsPaths = nativeFixturePathReplacements(
      'C:\\stage\\f',
      'C:\\stage\\f',
    )
    expect(windowsPaths).toContainEqual({
      search: 'C:\\stage\\f\\socket.json',
      replacement: '<NATIVE_FIXTURE>/socket.json',
    })
  })

  it.each([undefined, 60])(
    'creates a terminal fixture with requested width %s',
    async cols => {
      const stage = await makeStage()
      const env = {
        SOCKET_CLI_NATIVE_TEST_BINARY: '/tmp/socket',
        SOCKET_CLI_NATIVE_TEST_NODE_VERSION: '26.13.0',
        SOCKET_CLI_NATIVE_TEST_STAGE: stage,
        SOCKET_CLI_NATIVE_TEST_VERSION: '2.1.1-rc.10',
      }
      const fixture = await createNativeTerminalFixture(17, env, cols)
      expect(fixture.cwd).toBe(path.join(stage, 'f'))
      expect(fixture.terminal.cols).toBe(cols ?? 100)
      expect(fixture.terminal.rows).toBe(17)
    },
  )

  it('shows the last character of a prompt without waiting for another write', async () => {
    const fixture = await createNativeTerminalFixture(10, {
      SOCKET_CLI_NATIVE_TEST_BINARY: '/tmp/socket',
      SOCKET_CLI_NATIVE_TEST_NODE_VERSION: '26.13.0',
      SOCKET_CLI_NATIVE_TEST_STAGE: await makeStage(),
      SOCKET_CLI_NATIVE_TEST_VERSION: '2.1.1-rc.10',
    })
    fixture.terminal.backend.feed(Buffer.from('acme-lab'))
    fixture.terminal.backend.feed(Buffer.from('s'))
    expect(fixture.terminal.screen.getText()).toContain('acme-labs')
  })

  it('normalizes the socket-patch Windows executable label before terminal layout', async () => {
    const stage = await makeStage()
    const fixture = await createNativeTerminalFixture(
      10,
      {
        SOCKET_CLI_NATIVE_TEST_BINARY: '/tmp/socket',
        SOCKET_CLI_NATIVE_TEST_NODE_VERSION: '26.13.0',
        SOCKET_CLI_NATIVE_TEST_STAGE: stage,
        SOCKET_CLI_NATIVE_TEST_VERSION: '2.1.1-rc.10',
      },
      100,
      { normalizePatch: true },
    )
    fixture.terminal.backend.feed(Buffer.from('Usage: socket-patch.e'))
    fixture.terminal.backend.feed(
      Buffer.from('xe apply <PATH>\r\nsocket-patch-tool.exe\r\n'),
    )
    fixture.normalizer.flush()

    expect(fixture.terminal.screen.getText()).toContain(
      'Usage: socket-patch apply <PATH>',
    )
    expect(fixture.terminal.screen.getText()).toContain('socket-patch-tool.exe')
    expect(fixture.normalizer.matched('socket-patch.exe')).toBe(true)
  })

  it.each(['1.23.0', '2.1.1-rc.9', '2.1.1-rc.10'])(
    'masks CLI %s in banners and standalone version output',
    async appVersion => {
      const fixture = await createNativeTerminalFixture(10, {
        SOCKET_CLI_NATIVE_TEST_BINARY: '/tmp/socket',
        SOCKET_CLI_NATIVE_TEST_NODE_VERSION: '26.13.0',
        SOCKET_CLI_NATIVE_TEST_STAGE: await makeStage(),
        SOCKET_CLI_NATIVE_TEST_VERSION: appVersion,
      })
      const splitAt = appVersion.lastIndexOf('.') + 1
      fixture.terminal.backend.feed(
        Buffer.from(`CLI: v${appVersion.slice(0, splitAt)}`),
      )
      fixture.terminal.backend.feed(
        Buffer.from(
          `${appVersion.slice(splitAt)} | cmd: socket\r\n${appVersion}\r\nsocket-patch 5.1.0\r\n`,
        ),
      )
      fixture.normalizer.flush()

      expect(fixture.terminal.screen.getText().trim()).toBe(
        'CLI: <redacted> | cmd: socket\n<redacted>\nsocket-patch 5.1.0',
      )
    },
  )

  it('preserves pointer coordinates when ConPTY wraps a full row after a path', async () => {
    const stage = await makeStage()
    const fixture = await createNativeTerminalFixture(
      20,
      {
        SOCKET_CLI_NATIVE_TEST_BINARY: '/tmp/socket',
        SOCKET_CLI_NATIVE_TEST_NODE_VERSION: '26.13.0',
        SOCKET_CLI_NATIVE_TEST_STAGE: stage,
        SOCKET_CLI_NATIVE_TEST_VERSION: '2.1.1-rc.10',
      },
      140,
      { normalize: false },
    )
    expect(fixture.terminal.cols).toBe(140)
    expect(fixture.terminal.rows).toBe(20)
    const line = fixture.cwd.padEnd(fixture.terminal.cols)
    fixture.terminal.backend.feed(Buffer.from(line + '      Fix vulns'))
    expect(fixture.terminal.findText('Fix vulns')).toMatchObject({
      col: 6,
      row: 1,
    })
  })
})

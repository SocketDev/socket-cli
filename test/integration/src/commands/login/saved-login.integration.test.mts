import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import { beforeAll, expect, it, onTestFinished } from 'vitest'

import constants from '../../../../../src/constants.mts'
import { readOAuthCredentials } from '../../../../../src/utils/oauth.mts'

import type { SpawnOptionsWithoutStdio } from 'node:child_process'

const server = fileURLToPath(new URL('./oauth-server.cjs', import.meta.url))
const priorLogin = {
  authType: 'external-token',
  defaultOrg: 'previous',
  tokenSource: {
    provider: '1password',
    reference: 'op://Work/Socket/password',
    apiOrigin: 'https://api.socket.dev',
  },
}

let tools: string

beforeAll(async () => {
  tools = await mkdtemp(path.join(tmpdir(), 'socket-vault-'))
  if (process.platform === 'win32') {
    // `op read` runs the fixture's read script in the isolated home.
    await copyFile(process.execPath, path.join(tools, 'op.exe'))
  } else {
    await writeFile(
      path.join(tools, 'op'),
      '#!/bin/sh\n: > "$HOME/vault-read"\nexit 1\n',
      { mode: 0o700 },
    )
  }
  return () => rm(tools, { recursive: true, force: true })
})

async function savedLogin(session?: string) {
  const home = await mkdtemp(path.join(tmpdir(), 'socket-login-'))
  const settings = path.join(home, 'socket/settings')
  const config = path.join(settings, 'config.json')
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  await mkdir(settings, { recursive: true })
  await writeFile(
    config,
    Buffer.from(JSON.stringify(priorLogin)).toString('base64'),
  )
  if (process.platform === 'win32') {
    await writeFile(
      path.join(home, 'read'),
      "require('node:fs').writeFileSync('vault-read', ''); process.exitCode = 1",
    )
  }
  return {
    settings,
    config,
    marker: path.join(home, 'vault-read'),
    options: {
      cwd: home,
      env: {
        CI: '1',
        PATH: tools,
        HOME: home,
        USERPROFILE: home,
        LOCALAPPDATA: home,
        XDG_DATA_HOME: home,
        SSO_SESSION: session,
      },
      timeout: 10_000,
    },
  }
}

const cliArgs = ['--require', server, constants.distCliPath]

it.each([
  { args: ['--help'], status: 0, readsVault: false },
  { args: ['--version'], status: 0, readsVault: false },
  { args: ['logout'], status: 0, readsVault: false },
  {
    args: ['organization', 'list', '--config', '{}'],
    status: 2,
    readsVault: false,
  },
  // Prove the fake provider records a read when the command needs a token.
  { args: ['organization', 'list'], status: 1, readsVault: true },
])(
  'socket $args reads the saved vault only for authentication',
  async ({ args, readsVault, status }) => {
    const { marker, options } = await savedLogin()
    const result = spawnSync(process.execPath, [...cliArgs, ...args], {
      ...options,
      encoding: 'utf8',
    })
    expect(existsSync(marker)).toBe(readsVault)
    expect(result.status, result.error?.message ?? result.stderr).toBe(status)
  },
  15_000,
)

it('socket logout leaves the saved login alone with a config override', async () => {
  const { config, marker, options } = await savedLogin()
  const before = await readFile(config)
  const result = spawnSync(
    process.execPath,
    [...cliArgs, 'logout', '--config', '{}'],
    { ...options, encoding: 'utf8' },
  )
  expect(result.status, result.error?.message ?? result.stderr).toBe(1)
  expect(result.stderr).toContain('Remove the config override')
  expect(result.stderr).not.toContain('Successfully logged out')
  expect(await readFile(config)).toEqual(before)
  expect(existsSync(marker)).toBe(false)
}, 15_000)

it
  .skipIf(process.platform === 'win32' || process.geteuid?.() === 0)
  .each([
    priorLogin,
    { authType: 'api-token', apiToken: 'fixture-token' },
    { authType: 'oauth' },
    { apiKey: 'legacy-token' },
  ])(
  'socket logout reports read-only settings without a stack trace (%#)',
  async login => {
    const { config, marker, options, settings } = await savedLogin()
    const before = Buffer.from(JSON.stringify(login)).toString('base64')
    await writeFile(config, before)
    await chmod(settings, 0o500)
    try {
      const result = spawnSync(process.execPath, [...cliArgs, 'logout'], {
        ...options,
        encoding: 'utf8',
      })
      expect(result.status, result.error?.message ?? result.stderr).toBe(1)
      expect(result.stderr).toContain('Check your settings folder permissions')
      expect(result.stderr).not.toMatch(
        /Uncaught exception|Successfully logged out/,
      )
      expect(await readFile(config, 'utf8')).toBe(before)
      expect(existsSync(marker)).toBe(false)
    } finally {
      await chmod(settings, 0o700)
    }
  },
  15_000,
)

async function signIn(options: SpawnOptionsWithoutStdio, session: string) {
  const cli = spawn(process.execPath, [...cliArgs, 'login'], options)
  const closed = once(cli, 'close')
  let stderr = ''
  cli.stderr.on('data', chunk => {
    stderr += chunk
  })
  try {
    // The browser handles SSO. Send its result to the real CLI listener.
    const lines = createInterface({ input: cli.stdout })
    let status: number | undefined
    for await (const line of lines) {
      if (!line.startsWith('https://api.socket.dev/v1/oauth2/authorize?')) {
        continue
      }
      const { searchParams } = new URL(line)
      const callback = new URL(searchParams.get('redirect_uri') ?? '')
      expect(callback.href).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/,
      )
      const state = searchParams.get('state')
      if (!state) {
        throw new Error('Missing OAuth state')
      }
      callback.searchParams.set('state', state)
      if (session === 'denied') {
        callback.searchParams.set('error', 'access_denied')
      } else {
        callback.searchParams.set('code', 'test-code')
      }
      status = (await fetch(callback, { redirect: 'error' })).status
    }
    const [code] = await closed
    expect(status, stderr).toBe(session === 'denied' ? 400 : 200)
    return { code, stderr }
  } finally {
    cli.kill()
    await closed
  }
}

it.each(['granted', 'denied', 'missing'])(
  'socket login with an SSO session that is %s',
  async session => {
    const { config, marker, options, settings } = await savedLogin(session)
    const { code, stderr } = await signIn(options, session)
    expect(existsSync(marker)).toBe(false)
    const saved = JSON.parse(
      Buffer.from(await readFile(config, 'utf8'), 'base64').toString(),
    )
    const credentials = readOAuthCredentials(settings)
    if (session === 'granted') {
      expect(code, stderr).toBe(0)
      expect(saved).toMatchObject({
        authType: 'oauth',
        defaultOrg: 'work',
        apiToken: null,
      })
      expect(saved).not.toHaveProperty('tokenSource')
      expect(credentials).toMatchObject({
        accessToken: 'test-access',
        refreshToken: 'test-refresh',
      })
    } else {
      expect(code, stderr).toBe(1)
      expect(stderr).toContain(
        session === 'denied'
          ? 'Authorization was declined'
          : 'no accessible organization',
      )
      expect(saved).toEqual(priorLogin)
      expect(credentials).toBeUndefined()
    }
  },
  15_000,
)

import { describe, expect, it, vi } from 'vitest'

import { attemptLogin } from '../../../../../src/commands/login/attempt-login.mts'
import { attemptStoredLogin } from '../../../../../src/commands/login/attempt-stored-login.mts'
import { cmdLogin } from '../../../../../src/commands/login/cmd-login.mts'
import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
} from '../../../../../src/constants.mts'
import { cmdit, spawnSocketCli } from '../../../../utils.mts'

const { interactive, session } = vi.hoisted(() => ({
  interactive: vi.fn(() => true),
  session: { nonInteractive: false },
}))

vi.mock('@socketregistry/is-interactive/index.cjs', () => ({
  default: interactive,
}))
vi.mock(
  import('../../../../../src/utils/terminal/session.mts'),
  async original => ({
    ...(await original()),
    get nonInteractive() {
      return session.nonInteractive
    },
  }),
)
vi.mock('../../../../../src/commands/login/attempt-stored-login.mts', () => ({
  attemptStoredLogin: vi.fn(),
}))

vi.mock('../../../../../src/commands/login/attempt-login.mts', () => ({
  attemptLogin: vi.fn(),
}))

describe('socket login', async () => {
  const { binCliPath } = constants

  cmdit(
    ['login', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Sign in to Socket and configure the CLI

          Usage
            $ socket login [options]

          API Token Requirements
            - Quota: 1 unit

          Choose read or scan access, then sign in with your browser.
          If you see a link, open it on this computer and keep this command running.
          For CI jobs with no browser, set SOCKET_CLI_API_TOKEN.

          Options
            --api-base-url      API server for API-token login
            --api-proxy         Proxy to use when making connection to API server
            --api-token         Fallback if browser sign-in does not work
            --from              Read a token from 1password (op) or bitwarden
            --ref               1Password field or tag, or Bitwarden item ID
            --with-token        Read a token from stdin and save it in macOS Keychain

          Examples
            $ socket login
            $ socket login --api-proxy=http://localhost:1234"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket login\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain('`socket login`')
    },
  )

  cmdit(
    [
      'login',
      'mootools',
      FLAG_DRY_RUN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should require args with just dry-run',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(`"[DryRun]: Bailing now"`)
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket login\`, cwd: <redacted>"
      `)

      expect(code, 'dry-run should exit with code 0 if input ok').toBe(0)
    },
  )
})

it.each([
  [[], ['', '', false, true]],
  [
    [
      '--api-token',
      '--api-base-url=https://api.example.test',
      '--api-proxy=http://proxy.example.test:8080',
    ],
    ['https://api.example.test', 'http://proxy.example.test:8080', true, true],
  ],
] as const)('forwards interactive login options %j', async (args, expected) => {
  vi.mocked(attemptLogin).mockClear()
  await cmdLogin.run(args, import.meta, { parentName: 'socket' })

  expect(attemptLogin).toHaveBeenCalledExactlyOnceWith(...expected)
})

it.each([
  { nonInteractive: false, tty: false },
  { nonInteractive: true, tty: true },
])(
  'prints the sign-in link with nonInteractive=$nonInteractive and tty=$tty',
  async ({ nonInteractive, tty }) => {
    vi.mocked(attemptLogin).mockClear()
    session.nonInteractive = nonInteractive
    interactive.mockReturnValue(tty)
    try {
      await cmdLogin.run([], import.meta, { parentName: 'socket' })
    } finally {
      session.nonInteractive = false
      interactive.mockReturnValue(true)
    }

    expect(attemptLogin).toHaveBeenCalledExactlyOnceWith('', '', false, false)
  },
)

it.each([
  { nonInteractive: false, tty: false },
  { nonInteractive: true, tty: true },
])(
  'explains the API token prompt with nonInteractive=$nonInteractive and tty=$tty',
  async ({ nonInteractive, tty }) => {
    vi.mocked(attemptLogin).mockClear()
    session.nonInteractive = nonInteractive
    interactive.mockReturnValue(tty)
    try {
      await expect(
        cmdLogin.run(['--api-token'], import.meta, { parentName: 'socket' }),
      ).rejects.toThrow(
        'To enter an API token, use a terminal with prompts on. For scripts, set SOCKET_CLI_API_TOKEN.',
      )
    } finally {
      session.nonInteractive = false
      interactive.mockReturnValue(true)
    }

    expect(attemptLogin).not.toHaveBeenCalled()
  },
)

it('exits a dry run before signing in', async () => {
  vi.mocked(attemptLogin).mockClear()

  await cmdLogin.run([FLAG_DRY_RUN], import.meta, { parentName: 'socket' })

  expect(attemptLogin).not.toHaveBeenCalled()
})

it.each([
  [['--with-token'], 'keychain', undefined],
  [
    ['--from', 'op', '--ref', 'op://Example/Socket/password'],
    '1password',
    'op://Example/Socket/password',
  ],
  [
    ['--from', 'op', '--ref', 'tag:socket-api-token'],
    '1password',
    'tag:socket-api-token',
  ],
  [
    ['--from', '1password', '--ref', 'op://Example/Socket/password'],
    '1password',
    'op://Example/Socket/password',
  ],
  [
    ['--from', 'bitwarden', '--ref', '00000000-0000-4000-8000-000000000001'],
    'bitwarden',
    '00000000-0000-4000-8000-000000000001',
  ],
])(
  'routes %j to the chosen token source',
  async (argv, provider, reference) => {
    vi.mocked(attemptStoredLogin).mockClear()
    await cmdLogin.run(argv, import.meta, { parentName: 'socket' })
    expect(attemptStoredLogin).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        provider,
        ...(reference ? { reference } : {}),
      }),
    )
  },
)

it.each([
  [['--with-token', '--from', 'bitwarden']],
  [['--from=', '--ref=']],
  [['--with-token', '--from=']],
  [['--from', '1password']],
  [['--from', 'bitwarden', '--ref', 'tag:socket-api-token']],
  [['--ref', 'op://Example/Socket/password']],
])('rejects invalid token flags %j before reading a source', async argv => {
  vi.mocked(attemptStoredLogin).mockClear()
  vi.mocked(attemptLogin).mockClear()
  await expect(
    cmdLogin.run(argv, import.meta, { parentName: 'socket' }),
  ).rejects.toThrow()
  expect(attemptStoredLogin).not.toHaveBeenCalled()
  expect(attemptLogin).not.toHaveBeenCalled()
})

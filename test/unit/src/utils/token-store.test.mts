import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { afterEach, expect, it, vi } from 'vitest'

import {
  keychainSaveCommand,
  onePasswordItemReference,
  readStoredToken,
  readTokenInput,
  resolveLoginTokenReference,
  validLoginTokenReference,
} from '../../../../src/utils/token-store.mts'

let tempDir: string | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  if (tempDir) {
    await rm(tempDir, { force: true, recursive: true })
    tempDir = undefined
  }
})

it('reads one piped token split across chunks', async () => {
  await expect(
    readTokenInput(Readable.from(['sktsec_', 'example\r', '\n'])),
  ).resolves.toBe('sktsec_example')
})

it.each(['', 'first\nsecond\n', 'x'.repeat(8_193)])(
  'rejects invalid piped input without printing it',
  async input => {
    await expect(readTokenInput(Readable.from([input]))).rejects.toThrow(
      /Socket API token/,
    )
  },
)

it.skipIf(process.platform === 'win32')(
  'reads the requested 1Password field and hides tool errors',
  async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'socket-vault-test-'))
    const op = path.join(tempDir, 'op')
    vi.stubEnv('PATH', tempDir)
    const source = {
      apiOrigin: 'https://api.socket.dev',
      provider: '1password' as const,
      reference: 'op://Example Vault/Socket/password',
    }
    await writeFile(
      op,
      `#!/bin/sh\n[ "$#" = 3 ] && [ "$1" = read ] && [ "$2" = --no-newline ] && [ "$3" = '${source.reference}' ] || exit 1\nprintf '%s' sktsec_example\n`,
    )
    await chmod(op, 0o700)
    await expect(readStoredToken(source)).resolves.toBe('sktsec_example')
    await writeFile(
      op,
      '#!/bin/sh\necho "private-provider-output" >&2\nexit 1\n',
    )
    await expect(readStoredToken(source)).rejects.toThrow(
      'Could not read the Socket token. Sign in to 1Password and check the field.',
    )
  },
)

it.skipIf(process.platform === 'win32')(
  'reads the Bitwarden password by ID using the unlocked session',
  async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'socket-vault-test-'))
    const bw = path.join(tempDir, 'bw')
    const source = {
      apiOrigin: 'https://api.socket.dev',
      provider: 'bitwarden' as const,
      reference: '00000000-0000-4000-8000-000000000001',
    }
    vi.stubEnv('PATH', tempDir)
    vi.stubEnv('BW_SESSION', '')
    await expect(readStoredToken(source)).rejects.toThrow('Unlock Bitwarden')
    vi.stubEnv('BW_SESSION', 'test-session')
    await writeFile(
      bw,
      `#!/bin/sh\n[ "$#" = 3 ] && [ "$1" = get ] && [ "$2" = password ] && [ "$3" = '${source.reference}' ] && [ "$BW_SESSION" = test-session ] || exit 1\nprintf '%s\\n' sktsec_example\n`,
    )
    await chmod(bw, 0o700)
    await expect(readStoredToken(source)).resolves.toBe('sktsec_example')
  },
)

const taggedItem = {
  id: 'socket-item',
  tags: ['socket-api-token'],
  vault: { id: 'work-vault' },
}

it('accepts 1Password tag lists and rejects tags for Bitwarden', () => {
  expect(validLoginTokenReference('1password', 'tag:socket-api-token')).toBe(
    true,
  )
  expect(
    validLoginTokenReference('1password', 'tag:socket-api-token,work'),
  ).toBe(true)
  expect(
    validLoginTokenReference('1password', 'tag:socket-api-token,,work'),
  ).toBe(false)
  expect(validLoginTokenReference('1password', 'tag:')).toBe(false)
  expect(validLoginTokenReference('bitwarden', 'tag:socket-api-token')).toBe(
    false,
  )
})

it.each([
  [[], 'No 1Password item has all the requested tags'],
  [
    [taggedItem, { ...taggedItem, id: 'another-item' }],
    'More than one 1Password item',
  ],
  [[{ ...taggedItem, id: '../bad' }], 'Could not read the 1Password item ID'],
])(
  'rejects a missing, ambiguous, or invalid 1Password item',
  (items, error) => {
    expect(() =>
      onePasswordItemReference(JSON.stringify(items), ['socket-api-token']),
    ).toThrow(error)
  },
)

it.skipIf(process.platform === 'win32')(
  'resolves all requested 1Password tags to a stable password field link',
  async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'socket-vault-test-'))
    const op = path.join(tempDir, 'op')
    vi.stubEnv('PATH', tempDir)
    const items = JSON.stringify([
      { ...taggedItem, tags: ['socket-api-token', 'work'] },
      { ...taggedItem, id: 'other-item' },
      {
        ...taggedItem,
        id: 'nested-item',
        tags: ['socket-api-token/nested', 'work'],
      },
    ])
    await writeFile(
      op,
      `#!/bin/sh
[ "$#" = 5 ] && [ "$1" = item ] && [ "$2" = list ] &&
  [ "$3" = --format=json ] && [ "$4" = --include-archive=false ] &&
  [ "$5" = --tags=socket-api-token,work ] || exit 1
printf '%s' '${items}'
`,
    )
    await chmod(op, 0o700)
    await expect(
      resolveLoginTokenReference('1password', 'tag:socket-api-token, work'),
    ).resolves.toBe('op://work-vault/socket-item/password')
  },
)

it('reports an aborted lookup before it tries to start a provider', async () => {
  await expect(
    readStoredToken(
      {
        apiOrigin: 'https://api.socket.dev',
        provider: '1password',
        reference: 'op://Example/Socket/password',
      },
      AbortSignal.abort(),
    ),
  ).rejects.toMatchObject({ name: 'AbortError' })
})

it.skipIf(process.platform === 'win32')(
  'rejects oversized vault output without printing it',
  async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'socket-vault-test-'))
    const op = path.join(tempDir, 'op')
    vi.stubEnv('PATH', tempDir)
    await writeFile(op, '#!/bin/sh\nprintf "%09000d" 1\n')
    await chmod(op, 0o700)
    await expect(
      readStoredToken({
        apiOrigin: 'https://api.socket.dev',
        provider: '1password',
        reference: 'op://Example/Socket/password',
      }),
    ).rejects.toThrow('Could not read the Socket token.')
  },
)

it('rejects a Keychain command before it exceeds the system line limit', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  expect(keychainSaveCommand(id, 'test-token')).toContain(
    '-X 746573742d746f6b656e\n',
  )
  expect(() => keychainSaveCommand(id, 'x'.repeat(2_048))).toThrow(
    'too long for Keychain',
  )
})

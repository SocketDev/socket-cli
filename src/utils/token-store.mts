import { execFile } from 'node:child_process'
import {
  accessSync,
  existsSync,
  constants as fsConstants,
  realpathSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type VaultProvider = '1password' | 'bitwarden'
export type TokenSource = {
  provider: VaultProvider | 'keychain'
  reference: string
  apiOrigin: string
}

const keychainCommandLimit = 4_096
const keychainService = 'dev.socket.cli.api-token'
const security = '/usr/bin/security'
const tokenLimit = 8_192
const itemListLimit = 256 * 1024
const tagPrefix = 'tag:'
const opId = /^[a-z0-9_-]{1,128}$/iu
const toolTimeoutMs = 30_000
const itemId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu

export function normalizeToken(value: string): string {
  const token = value.replace(/\r?\n$/u, '')
  if (token.length > tokenLimit || !/^[!-~]+$/u.test(token)) {
    throw new Error('Expected one Socket API token.')
  }
  return token
}

export async function readTokenInput(input: AsyncIterable<Buffer | string>) {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const value of input) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
    bytes += chunk.length
    if (bytes > tokenLimit + 2) {
      throw new Error('The Socket API token is too long.')
    }
    chunks.push(chunk)
  }
  return normalizeToken(Buffer.concat(chunks).toString('utf8'))
}

export function validTokenReference(
  provider: TokenSource['provider'],
  reference: string,
): boolean {
  return provider === '1password'
    ? reference.length <= 1_024 &&
        /^op:\/\/[^/\p{Cc}]+(?:\/[^/\p{Cc}]+){2,3}$/u.test(reference)
    : itemId.test(reference)
}

function onePasswordTags(reference: string): string[] | undefined {
  if (!reference.startsWith(tagPrefix)) {
    return undefined
  }
  const value = reference.slice(tagPrefix.length)
  if (!value || value.length > 256 || /\p{Cc}/u.test(value)) {
    return undefined
  }
  const tags = value.split(',').map(tag => tag.trim())
  return tags.every(Boolean) ? [...new Set(tags)] : undefined
}

export function validLoginTokenReference(
  provider: VaultProvider,
  reference: string,
): boolean {
  return (
    validTokenReference(provider, reference) ||
    (provider === '1password' && onePasswordTags(reference) !== undefined)
  )
}

export async function resolveLoginTokenReference(
  provider: VaultProvider,
  reference: string,
): Promise<string> {
  if (validTokenReference(provider, reference)) {
    return reference
  }
  const tags = provider === '1password' ? onePasswordTags(reference) : undefined
  if (tags === undefined) {
    throw new Error('The vault reference is invalid.')
  }
  const { executable, toolPath } = findVaultTool('op')
  const output = await runTool(
    executable,
    [
      'item',
      'list',
      '--format=json',
      '--include-archive=false',
      `--tags=${tags.join(',')}`,
    ],
    'Could not look up the 1Password tag. Sign in and check the tag.',
    { provider, toolPath, outputLimit: itemListLimit },
  )
  return onePasswordItemReference(output, tags)
}

export function onePasswordItemReference(
  output: string,
  tags: readonly string[],
): string {
  let items: unknown
  try {
    items = JSON.parse(output)
  } catch {
    // Tool output can contain vault metadata. Keep it out of errors.
  }
  if (!Array.isArray(items)) {
    throw new Error('Could not read the list of 1Password items.')
  }
  const matches = items.filter(
    item =>
      Array.isArray(item?.tags) && tags.every(tag => item.tags.includes(tag)),
  )
  if (matches.length !== 1) {
    throw new Error(
      matches.length
        ? 'More than one 1Password item matches. Add another tag or use a full op:// field link.'
        : 'No 1Password item has all the requested tags. Check the tags or use a full op:// field link.',
    )
  }
  const [item] = matches
  const vaultId: unknown = item.vault?.id
  const id: unknown = item.id
  if (
    typeof vaultId !== 'string' ||
    !opId.test(vaultId) ||
    typeof id !== 'string' ||
    !opId.test(id)
  ) {
    throw new Error('Could not read the 1Password item ID.')
  }
  return `op://${vaultId}/${id}/password`
}

export function tokenApiOrigin(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
      return parsed.origin
    }
  } catch {
    // The configured value is omitted from the error.
  }
  throw new Error('Use an HTTPS Socket API URL for saved tokens.')
}

function runTool(
  file: string,
  args: string[],
  help: string,
  options?: {
    input?: string
    outputLimit?: number
    signal?: AbortSignal | undefined
    toolPath?: string
    provider?: VaultProvider
  },
): Promise<string> {
  const env = { ...process.env }
  for (const name of Object.keys(env)) {
    if (
      /^(?:SOCKET_|NODE_OPTIONS$|NODE_PATH$|DYLD_|LD_PRELOAD$)/iu.test(name) ||
      (name.startsWith('BW_') && options?.provider !== 'bitwarden') ||
      (name.startsWith('OP_') && options?.provider !== '1password')
    ) {
      delete env[name]
    }
  }
  if (options?.toolPath) {
    env['PATH'] = options.toolPath
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        cwd: os.homedir(),
        env,
        // A stalled provider may ignore a graceful stop. Keep the deadline hard.
        killSignal: 'SIGKILL',
        maxBuffer: options?.outputLimit ?? tokenLimit + 2,
        signal: options?.signal,
        timeout: toolTimeoutMs,
        windowsHide: true,
      },
      (error, output) => {
        // Errors include argv and sometimes provider output. Keep both private.
        if (options?.signal?.aborted) {
          reject(new DOMException('Token lookup canceled.', 'AbortError'))
        } else if (error) {
          reject(new Error(help))
        } else {
          resolve(output)
        }
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(options?.input)
  })
}

function isInDirectory(directory: string, filename: string): boolean {
  const rel = path.relative(directory, filename)
  return (
    rel === '' ||
    (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))
  )
}

function findVaultTool(name: 'op' | 'bw'): {
  executable: string
  toolPath: string
} {
  const file = process.platform === 'win32' ? name + '.exe' : name
  const cwd = realpathSync(process.cwd())
  const home = realpathSync(os.homedir())
  let worktree = cwd
  for (let dir = cwd; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) {
      worktree = dir
      break
    }
  }
  const restrictPath =
    worktree !== home && worktree !== path.parse(worktree).root
  const directories = (process.env['PATH'] ?? '')
    .split(path.delimiter)
    .flatMap(dir => {
      if (!path.isAbsolute(dir)) {
        return []
      }
      try {
        const resolved = realpathSync(dir)
        return restrictPath && isInDirectory(worktree, resolved)
          ? []
          : [resolved]
      } catch {
        return []
      }
    })
  for (const dir of directories) {
    try {
      const executable = realpathSync(path.join(dir, file))
      if (restrictPath && isInDirectory(worktree, executable)) {
        continue
      }
      accessSync(executable, fsConstants.X_OK)
      return { executable, toolPath: directories.join(path.delimiter) }
    } catch {
      // Try the next trusted PATH entry.
    }
  }
  throw new Error(`Install the ${name} CLI and add it to your PATH.`)
}

function requireKeychain(): void {
  if (process.platform !== 'darwin') {
    throw new Error(
      'Keychain login needs macOS. Use a vault or set SOCKET_CLI_API_TOKEN.',
    )
  }
}

export function keychainSaveCommand(reference: string, token: string): string {
  if (!validTokenReference('keychain', reference)) {
    throw new Error('The saved Keychain reference is invalid.')
  }
  const hex = Buffer.from(normalizeToken(token)).toString('hex')
  const command = `add-generic-password -T "" -a ${reference} -s ${keychainService} -X ${hex}\n`
  // Apple's interactive reader caps lines at MAX_LINE_LEN (4 KiB).
  if (command.length >= keychainCommandLimit) {
    throw new Error('The Socket API token is too long for Keychain.')
  }
  return command
}

export async function saveKeychainToken(reference: string, token: string) {
  requireKeychain()
  // security -i reads a command from stdin. Keep token bytes out of argv.
  // An empty trusted-app list asks the user to approve reads.
  await runTool(
    security,
    ['-i', '-q'],
    'Could not save the token. Unlock Keychain and try again.',
    { input: keychainSaveCommand(reference, token) },
  )
}

export async function removeKeychainToken(reference: string): Promise<void> {
  requireKeychain()
  if (!validTokenReference('keychain', reference)) {
    throw new Error('The saved Keychain reference is invalid.')
  }
  await runTool(
    security,
    ['delete-generic-password', '-a', reference, '-s', keychainService],
    'Could not remove the token from Keychain. Remove the Socket CLI item in Keychain Access.',
  )
}

export async function readStoredToken(
  source: TokenSource,
  signal?: AbortSignal,
) {
  if (signal?.aborted) {
    throw new DOMException('Token lookup canceled.', 'AbortError')
  }
  const { provider, reference } = source
  if (
    !['1password', 'bitwarden', 'keychain'].includes(provider) ||
    typeof reference !== 'string' ||
    !validTokenReference(provider, reference)
  ) {
    throw new Error(
      'The saved token source is invalid. Run socket login again.',
    )
  }
  if (provider === 'keychain') {
    requireKeychain()
    return normalizeToken(
      await runTool(
        security,
        ['find-generic-password', '-w', '-a', reference, '-s', keychainService],
        'Could not read the Socket token. Unlock Keychain and check the Socket CLI item.',
        { signal },
      ),
    )
  }
  if (provider === '1password') {
    const { executable, toolPath } = findVaultTool('op')
    return normalizeToken(
      await runTool(
        executable,
        ['read', '--no-newline', reference],
        'Could not read the Socket token. Sign in to 1Password and check the field.',
        { signal, toolPath, provider },
      ),
    )
  }
  if (!process.env['BW_SESSION']) {
    throw new Error(
      'Unlock Bitwarden and set BW_SESSION before reading the Socket token.',
    )
  }
  const { executable, toolPath } = findVaultTool('bw')
  return normalizeToken(
    await runTool(
      executable,
      ['get', 'password', reference],
      'Could not read the Socket token. Unlock Bitwarden and check the item.',
      { signal, toolPath, provider },
    ),
  )
}

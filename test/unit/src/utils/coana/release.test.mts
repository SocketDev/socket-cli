import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { c as createTar } from 'tar'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  apiFetch,
  cleanupBundledTool,
  getBundledTool,
  hasEmbeddedCoana,
  isSea,
  resolveDefaultApiToken,
  sendApiRequest,
  spawn,
  withEmbeddedCoana,
} = vi.hoisted(() => ({
  cleanupBundledTool: vi.fn(),
  getBundledTool: vi.fn(),
  hasEmbeddedCoana: vi.fn(() => false),
  isSea: vi.fn(() => false),
  apiFetch: vi.fn(),
  sendApiRequest: vi.fn(),
  resolveDefaultApiToken: vi.fn(),
  spawn: vi.fn(),
  withEmbeddedCoana: vi.fn(),
}))

vi.mock('../../../../../src/commands/ci/fetch-default-org-slug.mts', () => ({
  getDefaultOrgSlug: vi.fn(),
}))
vi.mock('../../../../../src/utils/api.mts', () => ({
  apiFetch,
  sendApiRequest,
}))
vi.mock('../../../../../src/sea/coana.mts', () => ({
  hasEmbeddedCoana,
  withEmbeddedCoana,
}))
vi.mock('../../../../../src/sea/runtime.mts', () => ({
  cleanupBundledTool,
  getBundledTool,
  isSea,
  runEmbeddedJsTool: vi.fn(),
}))
vi.mock('../../../../../src/utils/sdk.mts', () => ({
  getCliUserAgent: vi.fn(() => 'socket-cli/test'),
  getDefaultApiBaseUrl: vi.fn(() => 'https://api.socket.dev'),
  getDefaultProxyUrl: vi.fn(() => 'https://proxy.socket.dev'),
  resolveDefaultApiToken,
}))
vi.mock('../../../../../src/utils/spawn.mts', () => ({ spawn }))

import { getDefaultOrgSlug } from '../../../../../src/commands/ci/fetch-default-org-slug.mts'
import { spawnCoana } from '../../../../../src/utils/coana/release.mts'
import { withTmpDir } from '../../../../../src/utils/fs.mts'
import { Spinner } from '../../../../../src/utils/spinner.mts'

const releaseArtifact = (url: string) => ({
  ok: true,
  data: {
    version: '20.1.0',
    components: { cli: { url, size: 1, sha256: 'a'.repeat(64) } },
  },
})

const exitMessage = (detail: string) =>
  `The local Coana at /local/coana.mjs stopped (${detail}). Check Coana's output for details. If the cause is still unclear, please report it to Socket`

function withIsolatedTmpDir(fn: (tmpDir: string) => Promise<void>) {
  return withTmpDir('coana-silent-', async tmpDir => {
    const tmpdirSpy = vi.spyOn(os, 'tmpdir').mockReturnValue(tmpDir)
    try {
      await fn(tmpDir)
    } finally {
      tmpdirSpy.mockRestore()
    }
  })
}

async function createArchive(): Promise<Buffer> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coana-archive-test-'))
  try {
    await fs.writeFile(path.join(root, 'cli.js'), 'coana package entrypoint')
    const file = path.join(root, 'cli.tgz')
    await createTar({ cwd: root, gzip: true, file }, ['cli.js'])
    return await fs.readFile(file)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

describe('spawnCoana local executable', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '/local/coana.mjs')
    vi.stubEnv('npm_package_name', 'socket-cli')
    vi.stubEnv('SOCKET_CLI_API_TOKEN', 'user-token')
    resolveDefaultApiToken.mockResolvedValue('resolved-token')
    spawn.mockResolvedValue({ stdout: 'Coana output' })
    apiFetch.mockReset()
    sendApiRequest.mockReset()
  })

  it('uses Node and filters package and credential variables from the child environment', async () => {
    const result = await spawnCoana(['scan'], 'socket-org', {
      cwd: '/repo',
      env: {
        CUSTOM_OPTION: 'kept',
        npm_package_version: '1.0.0',
        SOCKET_CLI_CONFIG: '/secret/config',
        SOCKET_CLI_API_TOKEN: 'overridden-token',
      },
      repoName: 'service-a',
      stdio: 'pipe',
    })

    expect(result).toEqual({ ok: true, data: 'Coana output' })
    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      ['/local/coana.mjs', 'scan'],
      expect.objectContaining({
        cwd: '/repo',
        stdio: 'pipe',
        env: expect.objectContaining({
          CUSTOM_OPTION: 'kept',
          SOCKET_CLI_API_TOKEN: 'resolved-token',
          SOCKET_CLI_API_BASE_URL: 'https://api.socket.dev',
          SOCKET_CLI_API_PROXY: 'https://proxy.socket.dev',
          SOCKET_ORG_SLUG: 'socket-org',
          SOCKET_REPO_NAME: 'service-a',
        }),
      }),
    )
    const childEnv = vi.mocked(spawn).mock.calls[0]![2]!.env!
    expect(childEnv['npm_package_name']).toBeUndefined()
    expect(childEnv['npm_package_version']).toBeUndefined()
    expect(childEnv['SOCKET_CLI_CONFIG']).toBeUndefined()
  })

  it('runs a local native binary directly and preserves exit diagnostics', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '/local/coana')
    spawn.mockRejectedValue({
      code: 2,
      signal: 'SIGTERM',
      stderr: 'native command failed',
      stdout: 'fallback output',
    })

    await expect(
      spawnCoana(['--version'], 'socket-org'),
    ).resolves.toMatchObject({
      ok: false,
      message:
        'Coana command failed (exit code 2, signal SIGTERM): native command failed',
    })
    expect(spawn).toHaveBeenCalledWith(
      '/local/coana',
      ['--version'],
      expect.any(Object),
    )
  })

  it('points to terminal output and the log after a non-zero exit with inherited output', async () => {
    await withIsolatedTmpDir(async tmpDir => {
      const staleLog = path.join(tmpDir, 'coana-cli-stale', 'coana-log.txt')
      await fs.mkdir(path.dirname(staleLog))
      await fs.writeFile(staleLog, 'an earlier run')
      await fs.utimes(staleLog, new Date(0), new Date(0))
      await fs.mkdir(path.join(tmpDir, 'unrelated'))
      const freshLog = path.join(tmpDir, 'coana-cli-fresh', 'coana-log.txt')
      spawn.mockImplementation(async () => {
        await fs.mkdir(path.dirname(freshLog))
        await fs.writeFile(freshLog, 'this run')
        // A coarse kernel clock can stamp the log slightly before the spawn.
        const lagging = new Date(Date.now() - 100)
        await fs.utimes(freshLog, lagging, lagging)
        throw Object.assign(new Error('command failed'), {
          code: 1,
          signal: null,
          stderr: null,
          stdout: null,
        })
      })

      const result = await spawnCoana(['run'], 'socket-org')

      expect(result).toMatchObject({
        ok: false,
        data: expect.objectContaining({ code: 1 }),
        message: `${exitMessage('exit code 1')} and include Coana's log, ${freshLog}.`,
      })
    })
  })

  it('asks for a report when a silent exit left no log', async () => {
    await withIsolatedTmpDir(async () => {
      spawn.mockRejectedValue(
        Object.assign(new Error('command failed'), {
          code: null,
          signal: 'SIGKILL',
          stderr: '',
          stdout: '',
        }),
      )

      await expect(spawnCoana(['run'], 'socket-org')).resolves.toMatchObject({
        ok: false,
        message: `${exitMessage('signal SIGKILL')}.`,
      })
    })
  })

  it('preserves the bundled Node error when Coana could not start', async () => {
    const error = new Error('Embedded node payload failed SHA-256 verification')
    isSea.mockReturnValueOnce(true)
    getBundledTool.mockRejectedValueOnce(error)

    await expect(spawnCoana([], 'socket-org')).resolves.toEqual({
      ok: false,
      data: error,
      message: `Failed to launch Coana: ${error.message}`,
    })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports a missing local executable and returns authentication failures before spawning', async () => {
    spawn.mockRejectedValue(
      Object.assign(new Error('not found'), { code: 'ENOENT' }),
    )
    await expect(spawnCoana([], 'socket-org')).resolves.toMatchObject({
      ok: false,
      message: 'Failed to launch Coana: not found',
    })
    expect(spawn).toHaveBeenCalledOnce()

    spawn.mockClear()
    resolveDefaultApiToken.mockRejectedValueOnce(new Error('login required'))
    await expect(spawnCoana([], 'socket-org')).resolves.toEqual({
      ok: false,
      message: 'Socket authentication failed',
      cause: 'login required',
    })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('runs the bundled pin without fetching the Coana core', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    isSea.mockReturnValueOnce(true)
    hasEmbeddedCoana.mockReturnValueOnce(true)
    withEmbeddedCoana.mockImplementationOnce(run =>
      run('/embedded/node', '/embedded/cli-wrapper.mjs'),
    )

    await expect(spawnCoana(['run', '.'], 'socket-org')).resolves.toEqual({
      ok: true,
      data: 'Coana output',
    })
    expect(sendApiRequest).not.toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledWith(
      '/embedded/node',
      ['/embedded/cli-wrapper.mjs', 'run', '.'],
      expect.objectContaining({
        env: expect.objectContaining({
          SOCKET_CLI_API_TOKEN: 'resolved-token',
          SOCKET_ORG_SLUG: 'socket-org',
        }),
      }),
    )
  })

  it('reports a missing SEA core before requesting credentials or downloading', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    isSea.mockReturnValueOnce(true)

    await expect(spawnCoana(['run', '.'], 'socket-org')).resolves.toEqual({
      ok: false,
      message: 'This Socket CLI build is missing the Coana core.',
    })
    expect(resolveDefaultApiToken).not.toHaveBeenCalled()
    expect(sendApiRequest).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('resolves a cache miss by validating and installing the requested release', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coana-release-test-'))
    try {
      const cacheDirectory = path.join(root, 'cache')
      const archive = await createArchive()
      const sha256 = createHash('sha256').update(archive).digest('hex')
      const componentUrl = 'https://downloads.socket.dev/coana/cli.tgz'

      spawn.mockImplementation(async (_executable, args: string[]) => {
        if (args.includes('lookup')) {
          throw Object.assign(new Error('not cached'), { code: 4 })
        }
        if (args.includes('install')) {
          return { stdout: `${cacheDirectory}/cli` }
        }
        return { stdout: 'downloaded Coana result' }
      })
      sendApiRequest.mockResolvedValue({
        ok: true,
        data: {
          version: '20.1.0',
          components: {
            cli: { sha256, size: archive.length, url: componentUrl },
          },
        },
      })
      apiFetch.mockResolvedValue({
        ok: true,
        status: 200,
        body: Readable.from([archive]),
      })

      await expect(
        spawnCoana(['scan'], 'socket-org', { coanaVersion: '^20.0.0' }),
      ).resolves.toEqual({ ok: true, data: 'downloaded Coana result' })

      expect(sendApiRequest).toHaveBeenCalledWith(
        'orgs/socket-org/coana-cli/artifacts',
        {
          body: { components: ['cli'], version: '^20.0.0' },
          method: 'POST',
        },
      )
      expect(apiFetch).toHaveBeenCalledWith(
        componentUrl,
        expect.objectContaining({ headers: expect.any(Object) }),
      )
      expect(spawn).toHaveBeenCalledTimes(3)
      expect(spawn.mock.calls[1]?.[1]).toEqual([
        expect.any(String),
        'install',
        '20.1.0',
        'cli',
        sha256,
        expect.any(String),
      ])

      spawn.mockClear()
      spawn.mockResolvedValue({ stdout: cacheDirectory })
      await expect(
        spawnCoana([], 'socket-org', {
          coanaVersion: '20.1.0',
          minimumVersion: '21.0.0',
        }),
      ).resolves.toMatchObject({
        ok: false,
        message: 'Coana 20.1.0 is too old for this command',
      })
      expect(spawn).toHaveBeenCalledOnce()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('restores the download status when a complete tarball fails its checksum', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    const spinner = new Spinner({ text: 'Scanning' })
    vi.spyOn(spinner, 'isSpinning', 'get').mockReturnValue(true)
    const setText = vi.spyOn(spinner, 'setText')
    const archive = await createArchive()
    const artifact = releaseArtifact(
      'https://downloads.socket.dev/coana/cli.tgz',
    )
    artifact.data.components.cli.size = archive.length
    sendApiRequest.mockResolvedValueOnce(artifact)
    apiFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: Readable.from([archive]),
    })
    spawn.mockRejectedValueOnce({ code: 4 })

    await expect(
      spawnCoana([], 'socket-org', { coanaVersion: '^20.0.0', spinner }),
    ).resolves.toMatchObject({
      ok: false,
      cause: expect.stringContaining('does not match its checksum'),
    })
    expect(setText).toHaveBeenCalledWith('Downloading the Coana CLI 20.1.0...')
    expect(spinner.text).toBe('Scanning')
    expect(spawn).toHaveBeenCalledOnce()
  })

  it.each([
    { code: 3, message: 'Cannot write to the Coana cache' },
    { code: 1, message: 'The Coana cache failed' },
  ])(
    'reports a cache lookup failure with exit code $code',
    async ({ code, message }) => {
      vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
      spawn.mockRejectedValueOnce({ code, stderr: 'cache diagnostic' })
      await expect(
        spawnCoana([], 'socket-org', { coanaVersion: '20.1.0' }),
      ).resolves.toMatchObject({
        ok: false,
        message,
        cause: 'cache diagnostic',
      })
      expect(sendApiRequest).not.toHaveBeenCalled()
    },
  )

  it('reports a helper startup failure before requesting release artifacts', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    spawn.mockRejectedValueOnce(new Error('cache helper could not start'))
    await expect(
      spawnCoana([], 'socket-org', { coanaVersion: '20.1.0' }),
    ).resolves.toMatchObject({
      ok: false,
      cause: 'cache helper could not start',
    })
    expect(sendApiRequest).not.toHaveBeenCalled()
  })

  it('explains why a download needs an organization before contacting the artifact host', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    vi.mocked(getDefaultOrgSlug).mockResolvedValueOnce({
      ok: false,
      message: 'No organization selected',
      data: 'Choose an organization',
    })
    const result = await spawnCoana(['scan'], undefined, {
      coanaVersion: '^20.0.0',
    })
    expect(result).toMatchObject({
      ok: false,
      cause: expect.stringContaining(
        'No organization selected (Choose an organization)',
      ),
    })
    expect(sendApiRequest).not.toHaveBeenCalled()
    expect(apiFetch).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'renews an expired artifact URL for the exact release (renewal denied: %s)',
    async denied => {
      vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
      spawn.mockRejectedValue(
        Object.assign(new Error('not cached'), { code: 4 }),
      )
      const firstUrl = 'https://downloads.socket.dev/expired'
      const secondUrl = 'https://downloads.socket.dev/renewed'
      const failure = { ok: false, message: 'release access denied' }
      sendApiRequest
        .mockResolvedValueOnce(releaseArtifact(firstUrl))
        .mockResolvedValueOnce(denied ? failure : releaseArtifact(secondUrl))
      const expired = new Response(null, { status: 403 })
      apiFetch
        .mockResolvedValueOnce(expired)
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
      const result = await spawnCoana(['scan'], 'socket-org', {
        coanaVersion: '^20.0.0',
      })
      expect(sendApiRequest).toHaveBeenLastCalledWith(
        'orgs/socket-org/coana-cli/artifacts',
        { body: { components: ['cli'], version: '20.1.0' }, method: 'POST' },
      )
      expect(apiFetch.mock.calls.map(([url]) => url)).toEqual(
        denied ? [firstUrl] : [firstUrl, secondUrl],
      )
      expect(result).toMatchObject(
        denied
          ? failure
          : {
              ok: false,
              cause: 'downloads.socket.dev responded with status 503.',
            },
      )
    },
  )

  it('rejects a Coana artifact that exceeds its declared download size', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    const bytes = Buffer.from('archive exceeds metadata size')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    spawn.mockRejectedValue(Object.assign(new Error('not cached'), { code: 4 }))
    sendApiRequest.mockResolvedValue({
      ok: true,
      data: {
        version: '20.1.0',
        components: {
          cli: {
            sha256,
            size: bytes.length - 1,
            url: 'https://downloads.socket.dev/coana/oversized.tgz',
          },
        },
      },
    })
    apiFetch.mockResolvedValue({
      ok: true,
      status: 200,
      body: Readable.from([bytes]),
    })

    await expect(
      spawnCoana([], 'socket-org', { coanaVersion: '^20.0.0' }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Failed to get the Coana CLI ^20.0.0',
      cause: expect.stringContaining('larger than the expected'),
    })
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('rejects malformed Coana artifact metadata before downloading', async () => {
    vi.stubEnv('SOCKET_CLI_COANA_LOCAL_PATH', '')
    spawn.mockRejectedValue(Object.assign(new Error('not cached'), { code: 4 }))
    sendApiRequest.mockResolvedValue({
      ok: true,
      data: {
        version: '20.1.0',
        components: {
          cli: {
            sha256: 'not-a-sha256-digest',
            size: -1,
            url: 'http://downloads.socket.dev/coana/cli.tgz',
          },
        },
      },
    })

    await expect(
      spawnCoana([], 'socket-org', { coanaVersion: '^20.0.0' }),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Socket API error',
      cause: expect.stringContaining('Unexpected response'),
    })
    expect(apiFetch).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })
})

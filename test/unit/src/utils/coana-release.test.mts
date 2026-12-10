/**
 * Unit tests for launching the Coana CLI.
 *
 * Test Coverage:
 * - spawnCoana: runs cli-wrapper.mjs from the cache with the caller's args,
 *   cwd and environment, sets the variables Coana reads, leaves the user's
 *   API token variables out, and surfaces a failing run's output. Downloads
 *   through the mirror that SOCKET_COANA_MIRROR_URL names.
 *
 * Testing Approach:
 * A fake cli-wrapper.mjs is installed into a temporary cache with the real
 * coana-cache.mjs, so nothing is mocked. This needs dist/coana-cache.mjs, which
 * the build copies there.
 *
 * Related Files:
 * - utils/coana/release.mts (implementation)
 * - src/vendor/coana-cache.generated.mjs (the cache script)
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { c as createTar } from 'tar'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import constants, {
  COANA_CLI_VERSION,
  SOCKET_CLI_API_TOKEN_VARIABLES,
} from '../../../../src/constants.mts'
import {
  COANA_CLI_WRAPPER_FILENAME,
  coanaCacheDistPath,
  coanaCliWrapperPath,
} from '../../../../src/paths/coana.mts'
import * as seaRuntime from '../../../../src/sea/runtime.mts'
import * as api from '../../../../src/utils/api.mts'
import { spawnCoana } from '../../../../src/utils/coana/release.mts'
import {
  overrideCachedConfig,
  resetConfigForTesting,
} from '../../../../src/utils/config.mts'
import {
  getCliUserAgent,
  getDefaultApiBaseUrl,
  resolveDefaultApiToken,
} from '../../../../src/utils/sdk.mts'
import { spawn } from '../../../../src/utils/spawn.mts'

const CACHE_SCRIPT = coanaCacheDistPath(constants.distPath)
const VERSION = '1.2.3'

// Prints what it was run with, or fails the way Coana does for some errors.
const FAKE_CLI_WRAPPER = `
const args = process.argv.slice(2)
if (args[0] === 'fail') {
  process.stdout.write('error: Could not resolve 1 dependency(ies)\\n')
  process.exit(1)
}
process.stdout.write(JSON.stringify({ args, cwd: process.cwd(), env: process.env }))
`

type FakeRun = {
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

async function runFake(
  options?: Parameters<typeof spawnCoana>[2],
): Promise<FakeRun> {
  const result = await spawnCoana(['run', '.'], 'acme', {
    coanaVersion: VERSION,
    stdio: 'pipe',
    ...options,
  })
  if (!result.ok) {
    throw new Error(`${result.message}: ${result.cause}`)
  }
  return JSON.parse(result.data) as FakeRun
}

function signedUrl(signature: string): string {
  return `https://storage.googleapis.com/socket-coana-cli/objects/SHA.tar.gz?X-Goog-Signature=${signature}`
}

describe('spawnCoana', () => {
  const savedXdgCacheHome = process.env['XDG_CACHE_HOME']
  let tarball: Buffer
  let tarballSha256: string
  let tmpDir: string

  function artifactsResponse(version: string, url: string) {
    return {
      ok: true as const,
      data: {
        version,
        components: {
          cli: { sha256: tarballSha256, size: tarball.length, url },
        },
      },
    }
  }

  beforeAll(async () => {
    tmpDir = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'socket-coana-release-')),
    )
    process.env['XDG_CACHE_HOME'] = path.join(tmpDir, 'cache')
    // An install moves the files out of its extracted dir.
    await Promise.all(
      [VERSION, COANA_CLI_VERSION].map(async version => {
        const extracted = path.join(tmpDir, `extracted-${version}`)
        await fs.mkdir(extracted)
        await fs.writeFile(coanaCliWrapperPath(extracted), FAKE_CLI_WRAPPER)
        await spawn(
          'node',
          [CACHE_SCRIPT, 'install', version, 'cli', 'a'.repeat(64), extracted],
          { stdio: 'pipe' },
        )
      }),
    )
    const fixture = path.join(tmpDir, 'download-fixture')
    const archive = path.join(tmpDir, 'coana.tar.gz')
    await fs.mkdir(fixture)
    await fs.writeFile(coanaCliWrapperPath(fixture), FAKE_CLI_WRAPPER)
    await createTar({ cwd: fixture, file: archive, gzip: true }, [
      COANA_CLI_WRAPPER_FILENAME,
    ])
    tarball = await fs.readFile(archive)
    tarballSha256 = createHash('sha256').update(tarball).digest('hex')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    if (savedXdgCacheHome === undefined) {
      delete process.env['XDG_CACHE_HOME']
    } else {
      process.env['XDG_CACHE_HOME'] = savedXdgCacheHome
    }
    await fs.rm(tmpDir, { force: true, recursive: true })
  })

  it('runs the cached cli-wrapper.mjs with the args and cwd', async () => {
    const run = await runFake({ cwd: tmpDir })

    expect(run.args).toEqual(['run', '.'])
    expect(run.cwd).toBe(tmpDir)
  })

  it('downloads and runs Coana on the first SEA invocation', async () => {
    const version = '1.2.4'
    const url = 'https://example.test/coana.tar.gz'
    const sea = vi.spyOn(seaRuntime, 'isSea').mockReturnValue(true)
    const node = vi
      .spyOn(seaRuntime, 'getBundledTool')
      .mockResolvedValue(process.execPath)
    const cache = vi
      .spyOn(seaRuntime, 'runEmbeddedJsTool')
      .mockResolvedValueOnce({ code: 4, signal: null })
      .mockImplementation(async (_id, args, options) => {
        const result = await spawn(process.execPath, [CACHE_SCRIPT, ...args], {
          env: options?.env,
          stdio: 'pipe',
        })
        return { code: 0, signal: null, stdout: result.stdout }
      })
    const request = vi
      .spyOn(api, 'sendApiRequest')
      .mockResolvedValue(artifactsResponse(version, url))
    const download = vi
      .spyOn(api, 'apiFetch')
      .mockResolvedValue(new Response(new Uint8Array(tarball)))
    try {
      const options = { coanaVersion: version, cwd: tmpDir }
      expect((await runFake(options)).args).toEqual(['run', '.'])
      expect((await runFake(options)).args).toEqual(['run', '.'])
      expect(request).toHaveBeenCalledOnce()
      expect(request).toHaveBeenCalledWith('orgs/acme/coana-cli/artifacts', {
        body: { components: ['cli'], version },
        method: 'POST',
      })
      expect(download).toHaveBeenCalledOnce()
      expect(download).toHaveBeenCalledWith(url, expect.anything())
      expect(node).toHaveBeenCalledWith('node')
    } finally {
      for (const spy of [sea, node, cache, request, download]) {
        spy.mockRestore()
      }
    }
  })

  it('strips npm_package_* env vars to avoid E2BIG in big monorepos', async () => {
    process.env['npm_package_dependencies_react'] = '^18.2.0'
    // These carry registry and proxy settings from .npmrc.
    process.env['npm_config_registry'] = 'https://artifactory.example/npm/'
    try {
      const { env } = await runFake()

      expect(
        Object.entries(env).find(
          ([key]) => key.toLowerCase() === 'npm_package_dependencies_react',
        )?.[1],
      ).toBeUndefined()
      expect(
        Object.entries(env).find(
          ([key]) => key.toLowerCase() === 'npm_config_registry',
        )?.[1],
      ).toBe('https://artifactory.example/npm/')
    } finally {
      delete process.env['npm_package_dependencies_react']
      delete process.env['npm_config_registry']
    }
  })

  it('sets the variables Coana reads', async () => {
    overrideCachedConfig(JSON.stringify({ apiToken: 'socket-cli-token' }))
    try {
      const apiToken = await resolveDefaultApiToken()
      expect(apiToken).toBeTruthy()

      const { env } = await runFake({ repoName: 'repo' })

      expect(env).toMatchObject({
        SOCKET_CALLER_USER_AGENT: getCliUserAgent(),
        SOCKET_CLI_API_BASE_URL: getDefaultApiBaseUrl(),
        SOCKET_CLI_API_TOKEN: apiToken,
        SOCKET_CLI_VERSION: constants.ENV.INLINED_SOCKET_CLI_VERSION,
        SOCKET_ORG_SLUG: 'acme',
        SOCKET_REPO_NAME: 'repo',
      })
    } finally {
      resetConfigForTesting()
    }
  })

  it('applies caller environment overrides without replacing the Socket token', async () => {
    overrideCachedConfig(JSON.stringify({ apiToken: 'socket-cli-token' }))
    try {
      const apiToken = await resolveDefaultApiToken()
      const { env } = await runFake({
        env: {
          SOCKET_CALLER_USER_AGENT: 'custom-caller-agent/1.0.0',
          SOCKET_CLI_API_TOKEN: 'user-token',
        },
      })

      expect(env['SOCKET_CALLER_USER_AGENT']).toBe('custom-caller-agent/1.0.0')
      expect(env['SOCKET_CLI_API_TOKEN']).toBe(apiToken)
    } finally {
      resetConfigForTesting()
    }
  })

  it.for([
    { name: 'names no repository', repoName: undefined },
    {
      name: 'names the default repository',
      repoName: 'socket-default-repository',
    },
  ])(
    "leaves the user's SOCKET_REPO_NAME when socket-cli $name",
    async ({ repoName }) => {
      vi.stubEnv('SOCKET_REPO_NAME', 'users-repo')

      const { env } = await runFake({ repoName })

      expect(env['SOCKET_REPO_NAME']).toBe('users-repo')
    },
  )

  it("doesn't add constants.processEnv to Coana's environment", async () => {
    // Set for every socket-cli process.
    expect(constants.processEnv['SOCKET_CLI_GIT_USER_NAME']).toBeTruthy()

    const { env } = await runFake()

    expect(env['SOCKET_CLI_GIT_USER_NAME']).toBeUndefined()
  })

  // Coana gets the token as SOCKET_CLI_API_TOKEN.
  it.for([
    ...SOCKET_CLI_API_TOKEN_VARIABLES.filter(
      name => name !== 'SOCKET_CLI_API_TOKEN',
    ).map(name => ({ name, value: 'users-token' })),
    { name: 'SOCKET_CLI_CONFIG', value: '{"apiToken":"users-token"}' },
  ])(
    "leaves the user's $name out of Coana's environment",
    async ({ name, value }) => {
      vi.stubEnv(name, value)

      const { env } = await runFake()

      expect(env[name]).toBeUndefined()
    },
  )

  it('refuses a Coana older than the minimum, naming the minimum', async () => {
    const result = await spawnCoana(['run', '.'], 'acme', {
      coanaVersion: VERSION,
      minimumVersion: COANA_CLI_VERSION,
      stdio: 'pipe',
    })

    expect(result.ok).toBe(false)
    expect(result.message).toBe(`Coana ${VERSION} is too old for this command`)
    expect(result.cause).toContain(`Coana ${COANA_CLI_VERSION} or newer`)
  })

  it('runs a Coana at the minimum', async () => {
    const run = await runFake({
      coanaVersion: COANA_CLI_VERSION,
      minimumVersion: COANA_CLI_VERSION,
    })

    expect(run.args).toEqual(['run', '.'])
  })

  describe('through SOCKET_COANA_MIRROR_URL', () => {
    const MIRROR_URL = 'https://mirror.test/socket-coana-cli'

    /**
     * Runs Coana from an empty cache. The Socket API answers with `signedUrls`
     * in turn. Downloads fail with `failures` in turn, a status or a thrown
     * error, then answer with the tarball.
     */
    async function runFromMirror({
      failures = [],
      mirrorUrl = MIRROR_URL,
      signedUrls,
    }: {
      failures?: Array<number | Error>
      mirrorUrl?: string
      signedUrls: string[]
    }) {
      vi.stubEnv(
        'XDG_CACHE_HOME',
        await fs.mkdtemp(path.join(tmpDir, 'mirror-cache-')),
      )
      vi.stubEnv('SOCKET_COANA_MIRROR_URL', mirrorUrl)
      const request = vi
        .spyOn(api, 'sendApiRequest')
        .mockRejectedValue(new Error('Unexpected request'))
      for (const url of signedUrls) {
        request.mockResolvedValueOnce(artifactsResponse(VERSION, url))
      }
      // A body can be read only once, so each download gets a new Response.
      const download = vi
        .spyOn(api, 'apiFetch')
        .mockImplementation(async () => new Response(new Uint8Array(tarball)))
      for (const failure of failures) {
        if (typeof failure === 'number') {
          download.mockResolvedValueOnce(
            new Response(null, { status: failure }),
          )
        } else {
          download.mockRejectedValueOnce(failure)
        }
      }
      const result = await spawnCoana(['run', '.'], 'acme', {
        coanaVersion: VERSION,
        stdio: 'pipe',
      })
      return {
        downloads: download.mock.calls.map(call => call[0]),
        requests: request.mock.calls.length,
        result,
      }
    }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it("replaces the bucket's prefix with the mirror's URL and keeps the signature", async () => {
      const { downloads, result } = await runFromMirror({
        signedUrls: [signedUrl('first')],
      })

      expect(result.ok).toBe(true)
      expect(downloads).toEqual([
        'https://mirror.test/socket-coana-cli/objects/SHA.tar.gz?X-Goog-Signature=first',
      ])
    })

    it('rewrites the URL it requests anew after the mirror refuses one', async () => {
      const { downloads, requests, result } = await runFromMirror({
        failures: [403],
        signedUrls: [signedUrl('first'), signedUrl('second')],
      })

      expect(result.ok).toBe(true)
      expect(requests).toBe(2)
      expect(downloads).toEqual([
        'https://mirror.test/socket-coana-cli/objects/SHA.tar.gz?X-Goog-Signature=first',
        'https://mirror.test/socket-coana-cli/objects/SHA.tar.gz?X-Goog-Signature=second',
      ])
    })

    it("names the mirror's host when a download fails", async () => {
      const { result } = await runFromMirror({
        failures: [500],
        signedUrls: [signedUrl('first')],
      })

      expect(result).toEqual({
        ok: false,
        message: `Failed to download the Coana CLI ${VERSION}`,
        cause: 'mirror.test responded with status 500.',
      })
    })

    it("names the mirror's host when it can't be reached, with an idle timeout", async () => {
      const { result } = await runFromMirror({
        failures: [new Error('connect ECONNREFUSED 192.0.2.1:443')],
        signedUrls: [signedUrl('first')],
      })

      expect(result).toEqual({
        ok: false,
        message: `Failed to get the Coana CLI ${VERSION}`,
        cause:
          'Downloading from mirror.test failed: connect ECONNREFUSED 192.0.2.1:443',
      })
      expect(api.apiFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ timeout: 60_000 }),
      )
    })

    it('ignores an invalid value and a URL outside the bucket when the resolved version is cached', async () => {
      vi.stubEnv('SOCKET_COANA_MIRROR_URL', 'http://mirror.test/')
      vi.spyOn(api, 'sendApiRequest').mockResolvedValue(
        artifactsResponse(VERSION, 'https://example.test/coana.tar.gz'),
      )
      const download = vi
        .spyOn(api, 'apiFetch')
        .mockRejectedValue(new Error('Unexpected download'))

      const run = await runFake({ coanaVersion: '^1.2.0' })

      expect(run.args).toEqual(['run', '.'])
      expect(download).not.toHaveBeenCalled()
    })

    it.for([
      'https://storage.googleapis.com/another-bucket/objects/SHA.tar.gz?X-Goog-Signature=secret',
      'https://storage.googleapis.com/socket-coana-cli/../another-bucket/objects/SHA.tar.gz?X-Goog-Signature=secret',
      'https://storage.googleapis.com/socket-coana-cli/%2e%2e/another-bucket/objects/SHA.tar.gz?X-Goog-Signature=secret',
    ])(
      'refuses %s, outside the bucket, without showing its signature',
      async url => {
        const { downloads, result } = await runFromMirror({ signedUrls: [url] })

        expect(result).toEqual({
          ok: false,
          message: `Failed to get the Coana CLI ${VERSION}`,
          cause:
            'Socket provided the Coana CLI at https://storage.googleapis.com/another-bucket/objects/SHA.tar.gz, outside https://storage.googleapis.com/socket-coana-cli/, which SOCKET_COANA_MIRROR_URL mirrors.',
        })
        expect(downloads).toEqual([])
      },
    )

    it.for([
      'not a URL',
      'http://mirror.test/',
      'ftp://mirror.test/',
      'https://mirror.test/?token=secret',
      'https://mirror.test/#secret',
      'https://mirror.test/?',
      'https://mirror.test/#',
    ])('refuses %s without showing it', async mirrorUrl => {
      const { downloads, result } = await runFromMirror({
        mirrorUrl,
        signedUrls: [signedUrl('first')],
      })

      expect(result).toEqual({
        ok: false,
        message: `Failed to get the Coana CLI ${VERSION}`,
        cause:
          'SOCKET_COANA_MIRROR_URL must be an https URL without a query or fragment.',
      })
      expect(downloads).toEqual([])
    })
  })

  it('surfaces captured stdout when stderr is empty (Coana logs some failures to stdout)', async () => {
    const result = await spawnCoana(['fail'], 'acme', {
      coanaVersion: VERSION,
      stdio: 'pipe',
    })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('Coana command failed (exit code 1)')
    expect(result.message).toContain('Could not resolve 1 dependency(ies)')
  })
})

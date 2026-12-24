import { once } from 'node:events'
import { existsSync, promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

import constants from '../../../../../src/constants.mts'
import { startLocalNpmRegistry } from '../../../../utils/npm-registry.mts'
import { spawnSocketCli } from '../../../../utils.mts'

import type { LocalNpmRegistry } from '../../../../utils/npm-registry.mts'
import type { Server } from 'node:http'

type ApiComponent = { purl: string }
type ApiRequestBody = { components?: ApiComponent[] | undefined }

const FLAGGED_PURL = 'pkg:npm/example@1.0.1'
const TIMEOUT = 120_000

let api: Server
let apiBaseUrl: string
let projectDir: string
let registry: LocalNpmRegistry
let scannedPurls: string[]

function artifactRow(purl: string): object {
  const id = purl.slice('pkg:npm/'.length)
  const atIndex = id.lastIndexOf('@')
  return {
    alerts:
      purl === FLAGGED_PURL
        ? [
            {
              action: 'error',
              category: 'supplyChainRisk',
              key: 'example-malware',
              severity: 'critical',
              type: 'malware',
            },
          ]
        : [],
    id: purl,
    name: id.slice(0, atIndex),
    type: 'npm',
    version: id.slice(atIndex + 1),
  }
}

// pnpm can keep its virtual store outside the project.
async function installedExampleVersion(): Promise<string | undefined> {
  const manifest = path.join(
    projectDir,
    'node_modules',
    'example',
    'package.json',
  )
  if (!existsSync(manifest)) {
    return undefined
  }
  return JSON.parse(await fs.readFile(manifest, 'utf8')).version
}

async function socketPnpm(args: string[], cwd = projectDir) {
  return await spawnSocketCli(constants.binCliPath, ['pnpm', ...args], {
    cwd,
    env: {
      NO_PROXY: '127.0.0.1',
      SOCKET_CLI_API_BASE_URL: apiBaseUrl,
      SOCKET_CLI_API_PROXY: '',
      SOCKET_CLI_API_TOKEN: 'fixture-token',
    },
    timeout: TIMEOUT,
  })
}

async function writePackageJson(dependencies: {
  [name: string]: string
}): Promise<string> {
  const content = `${JSON.stringify({ dependencies, name: 'app', version: '0.0.0' }, null, 2)}\n`
  await fs.writeFile(path.join(projectDir, 'package.json'), content)
  return content
}

beforeAll(async () => {
  registry = await startLocalNpmRegistry()
  api = createServer(async (req, res) => {
    let payload = ''
    for await (const chunk of req) {
      payload += chunk
    }
    const body: ApiRequestBody = payload.startsWith('{')
      ? JSON.parse(payload)
      : {}
    if (!Array.isArray(body.components)) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    const purls = body.components.map(({ purl }) => purl)
    scannedPurls.push(...purls)
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    res.end(
      purls.map(purl => `${JSON.stringify(artifactRow(purl))}\n`).join(''),
    )
  })
  api.listen(0, '127.0.0.1')
  await once(api, 'listening')
  const address = api.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing API address')
  }
  apiBaseUrl = `http://127.0.0.1:${address.port}/v0/`
})

afterAll(async () => {
  api.closeAllConnections()
  await api[Symbol.asyncDispose]()
  await registry.close()
})

beforeEach(async () => {
  scannedPurls = []
  projectDir = await fs.mkdtemp(path.join(tmpdir(), 'socket-pnpm-resolve-'))
  await fs.writeFile(
    path.join(projectDir, '.npmrc'),
    [
      `registry=${registry.url}`,
      'node-linker=isolated',
      'enable-global-virtual-store=false',
      `store-dir=${path.join(projectDir, '.pnpm-store')}`,
      `cache-dir=${path.join(projectDir, '.pnpm-cache')}`,
      '',
    ].join('\n'),
  )
})

afterEach(async () => {
  await fs.rm(projectDir, { force: true, recursive: true })
})

it(
  'blocks an update to a flagged version inside the locked range',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.0'])
    const packageJson = await writePackageJson({ example: '^1.0.0' })
    expect((await socketPnpm(['install'])).code).toBe(0)
    const lockfilePath = path.join(projectDir, 'pnpm-lock.yaml')
    const lockfile = await fs.readFile(lockfilePath, 'utf8')

    registry.setVersions('example', ['1.0.0', '1.0.1'])
    scannedPurls = []
    const result = await socketPnpm(['update', 'example'])

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('exiting due to risks')
    expect(scannedPurls).toContain(FLAGGED_PURL)
    expect(await installedExampleVersion()).toBe('1.0.0')
    expect(await fs.readFile(lockfilePath, 'utf8')).toBe(lockfile)
    expect(
      await fs.readFile(path.join(projectDir, 'package.json'), 'utf8'),
    ).toBe(packageJson)
  },
)

it(
  'scans the resolved versions when the project has no lockfile',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.0', '1.0.1'])
    await writePackageJson({ example: '^1.0.0' })

    const result = await socketPnpm(['install'])

    expect(result.code).toBe(1)
    expect(scannedPurls).toEqual([FLAGGED_PURL])
    expect(await installedExampleVersion()).toBeUndefined()
    expect(existsSync(path.join(projectDir, 'pnpm-lock.yaml'))).toBe(false)
  },
)

it(
  'installs the resolved versions after a clean scan',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.0', '1.0.2'])
    await writePackageJson({ example: '^1.0.0' })

    const result = await socketPnpm(['install'])

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toEqual(['pkg:npm/example@1.0.2'])
    expect(await installedExampleVersion()).toBe('1.0.2')
  },
)

it(
  'installs a saved dev dependency from the resolved lockfile',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.2'])
    await writePackageJson({})

    const result = await socketPnpm([
      'add',
      'example',
      '-D',
      '--save-exact',
      '--ignore-workspace-root-check',
    ])

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toContain('pkg:npm/example@1.0.2')
    expect(await installedExampleVersion()).toBe('1.0.2')
    expect(
      JSON.parse(
        await fs.readFile(path.join(projectDir, 'package.json'), 'utf8'),
      ),
    ).toMatchObject({ devDependencies: { example: '1.0.2' } })
  },
)

it(
  'installs an updated version from the resolved lockfile',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.0'])
    await writePackageJson({ example: '^1.0.0' })
    expect((await socketPnpm(['install'])).code).toBe(0)
    registry.setVersions('example', ['1.0.0', '1.0.2'])
    scannedPurls = []

    const result = await socketPnpm(['update', 'example'])

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toEqual(['pkg:npm/example@1.0.2'])
    const installed = await fs.readFile(
      path.join(projectDir, 'node_modules', 'example', 'package.json'),
      'utf8',
    )
    expect(JSON.parse(installed)).toMatchObject({ version: '1.0.2' })
  },
)

it(
  'warns about local dependencies Socket cannot look up',
  { timeout: TIMEOUT },
  async () => {
    const localDir = path.join(projectDir, 'local-dep')
    await fs.mkdir(localDir)
    await fs.writeFile(
      path.join(localDir, 'package.json'),
      JSON.stringify({ name: 'local-dep', version: '1.0.0' }),
    )
    await writePackageJson({ 'local-dep': 'file:./local-dep' })

    const result = await socketPnpm(['install'])

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toEqual([])
    expect(result.stderr).toMatch(/cannot scan 1 pnpm dependency/)
    expect(result.stderr).not.toContain('local-dep@file:local-dep')
  },
)

it(
  'scans the workspace lockfile from a workspace package',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.0', '1.0.1'])
    const packageDir = path.join(projectDir, 'packages', 'app')
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(
      path.join(projectDir, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )
    await fs.writeFile(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ name: 'root', private: true }),
    )
    await fs.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({ dependencies: { example: '^1.0.0' }, name: 'app' }),
    )

    const result = await socketPnpm(['install'], packageDir)

    expect(result.code).toBe(1)
    expect(scannedPurls).toEqual([FLAGGED_PURL])
    expect(existsSync(path.join(projectDir, 'pnpm-lock.yaml'))).toBe(false)
  },
)

it(
  'scans the package an npm alias resolves to',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.0', '1.0.1'])
    const packageJson = await writePackageJson({})

    const result = await socketPnpm(['add', 'renamed@npm:example@1.0.1'])

    expect(result.code).toBe(1)
    expect(scannedPurls).toContain(FLAGGED_PURL)
    expect(
      await fs.readFile(path.join(projectDir, 'package.json'), 'utf8'),
    ).toBe(packageJson)
  },
)

it(
  'restores the manifest for a filtered workspace package with no prior lockfile',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.0', '1.0.1'])
    await writePackageJson({})
    const packageDir = path.join(projectDir, 'packages', 'app')
    const manifest = path.join(packageDir, 'package.json')
    const original = JSON.stringify({ name: 'filtered-app', version: '1.0.0' })
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(manifest, original)
    await fs.writeFile(
      path.join(projectDir, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )

    const result = await socketPnpm([
      '--filter',
      'filtered-app',
      'add',
      'example@^1.0.0',
    ])

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('exiting due to risks')
    expect(scannedPurls).toContain(FLAGGED_PURL)
    expect(await fs.readFile(manifest, 'utf8')).toBe(original)
  },
)

it('uses the requested lockfile directory', { timeout: TIMEOUT }, async () => {
  registry.setVersions('example', ['1.0.2'])
  await writePackageJson({ example: '^1.0.0' })
  await fs.mkdir(path.join(projectDir, 'locks'))

  const result = await socketPnpm(['install', '--lockfile-dir', 'locks'])

  expect(result.code, result.stderr).toBe(0)
  expect(scannedPurls).toEqual(['pkg:npm/example@1.0.2'])
  expect(existsSync(path.join(projectDir, 'locks', 'pnpm-lock.yaml'))).toBe(
    true,
  )
})

it(
  'scans a package lockfile when the workspace has separate lockfiles',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.2'])
    await writePackageJson({})
    const packageDir = path.join(projectDir, 'packages', 'app')
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        dependencies: { example: '^1.0.0' },
        name: 'app',
        version: '1.0.0',
      }),
    )
    await fs.writeFile(
      path.join(projectDir, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\nsharedWorkspaceLockfile: false\n',
    )

    const result = await socketPnpm(['install'], packageDir)

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toEqual(['pkg:npm/example@1.0.2'])
    expect(existsSync(path.join(packageDir, 'pnpm-lock.yaml'))).toBe(true)
  },
)

it(
  'uses the current package lockfile when a workspace is ignored',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.2'])
    await writePackageJson({})
    const packageDir = path.join(projectDir, 'packages', 'app')
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(
      path.join(packageDir, '.npmrc'),
      `registry=${registry.url}\n`,
    )
    await fs.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        dependencies: { example: '^1.0.0' },
        name: 'app',
        version: '1.0.0',
      }),
    )
    await fs.writeFile(
      path.join(projectDir, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )

    const result = await socketPnpm(
      ['install', '--ignore-workspace'],
      packageDir,
    )

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toEqual(['pkg:npm/example@1.0.2'])
    expect(existsSync(path.join(packageDir, 'pnpm-lock.yaml'))).toBe(true)
    expect(existsSync(path.join(projectDir, 'pnpm-lock.yaml'))).toBe(false)
  },
)

it(
  'probes the project selected by the pnpm prefix option',
  { timeout: TIMEOUT },
  async () => {
    registry.setVersions('example', ['1.0.2'])
    await writePackageJson({})
    const packageDir = path.join(projectDir, 'nested')
    await fs.mkdir(packageDir)
    await fs.copyFile(
      path.join(projectDir, '.npmrc'),
      path.join(packageDir, '.npmrc'),
    )
    await fs.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        dependencies: { example: '^1.0.0' },
        name: 'nested',
        version: '1.0.0',
      }),
    )

    const result = await socketPnpm(['--prefix', 'nested', 'install'])

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toEqual(['pkg:npm/example@1.0.2'])
    expect(existsSync(path.join(packageDir, 'pnpm-lock.yaml'))).toBe(true)
    expect(existsSync(path.join(projectDir, 'pnpm-lock.yaml'))).toBe(false)
  },
)

it.each(['--ignore-workspace=false', '--no-ignore-workspace'])(
  'uses the workspace lockfile with %s',
  { timeout: TIMEOUT },
  async workspaceOption => {
    registry.setVersions('example', ['1.0.2'])
    await writePackageJson({})
    const packageDir = path.join(projectDir, 'packages', 'app')
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(
      path.join(packageDir, 'package.json'),
      JSON.stringify({
        dependencies: { example: '^1.0.0' },
        name: 'app',
        version: '1.0.0',
      }),
    )
    await fs.writeFile(
      path.join(projectDir, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )

    const result = await socketPnpm(['install', workspaceOption], packageDir)

    expect(result.code, result.stderr).toBe(0)
    expect(scannedPurls).toEqual(['pkg:npm/example@1.0.2'])
    expect(existsSync(path.join(projectDir, 'pnpm-lock.yaml'))).toBe(true)
    expect(existsSync(path.join(packageDir, 'pnpm-lock.yaml'))).toBe(false)
  },
)

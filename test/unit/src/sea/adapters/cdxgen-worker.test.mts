import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

const worker = vi.hoisted(() => {
  const data: { socketIpc: unknown } = { socketIpc: undefined }
  return data
})
const native = vi.hoisted(() => ({
  childProcess: {},
  dgram: {},
  http: {},
  http2: {},
  https: {},
  net: { Socket: { prototype: {} } },
  tls: { TLSSocket: { prototype: {} } },
  sync: vi.fn(),
}))

vi.mock(import('node:worker_threads'), async original => ({
  ...(await original()),
  workerData: worker,
}))
vi.mock('node:child_process', async original => ({
  ...(await original<typeof import('node:child_process')>()),
  default: native.childProcess,
}))
vi.mock('node:dgram', async original => ({
  ...(await original<typeof import('node:dgram')>()),
  default: native.dgram,
}))
vi.mock('node:http', async original => ({
  ...(await original<typeof import('node:http')>()),
  default: native.http,
}))
vi.mock('node:http2', async original => ({
  ...(await original<typeof import('node:http2')>()),
  default: native.http2,
}))
vi.mock('node:https', async original => ({
  ...(await original<typeof import('node:https')>()),
  default: native.https,
}))
vi.mock('node:net', async original => ({
  ...(await original<typeof import('node:net')>()),
  default: native.net,
}))
vi.mock('node:tls', async original => ({
  ...(await original<typeof import('node:tls')>()),
  default: native.tls,
}))
vi.mock('node:module', async original => ({
  ...(await original<typeof import('node:module')>()),
  syncBuiltinESMExports: native.sync,
}))

const createNodejsBom = vi.hoisted(() => vi.fn())
vi.mock('/src/sea/adapters/lib/cli/index.js', () => ({ createNodejsBom }))

afterEach(() => {
  worker.socketIpc = undefined
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('blocks process and network APIs before attempting to load the SBOM generator', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), 'socket-worker-boundaries-'))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  await Promise.all([
    writeFile(path.join(root, 'package.json'), '{}'),
    writeFile(path.join(root, 'package-lock.json'), '{"lockfileVersion":2}'),
  ])
  vi.stubEnv('CDXGEN_PLUGINS_DIR', undefined)
  vi.stubEnv('CDXGEN_ALLOWED_COMMANDS', undefined)
  vi.stubGlobal('fetch', globalThis.fetch)
  worker.socketIpc = {
    outputPath: path.join(root, 'bom.json'),
    projectPath: root,
    sourceRoot: root,
  }
  await expect(
    import('../../../../../src/sea/adapters/cdxgen-worker.mts'),
  ).rejects.toThrow('supports package-lock versions 1 and 3 only')

  const methods = [
    ...Object.values(native.childProcess),
    ...Object.values(native.dgram),
    ...Object.values(native.http),
    ...Object.values(native.http2),
    ...Object.values(native.https),
    ...Object.values(native.net).filter(value => typeof value === 'function'),
    ...Object.values(native.net.Socket.prototype),
    ...Object.values(native.tls).filter(value => typeof value === 'function'),
    ...Object.values(native.tls.TLSSocket.prototype),
    globalThis.fetch,
  ]
  expect(methods).toHaveLength(19)
  for (const method of methods) {
    if (typeof method !== 'function') {
      throw new TypeError('Expected a restricted worker API')
    }
    expect(() => Reflect.apply(method, null, [])).toThrow(
      'cannot start subprocesses or access the network',
    )
  }
  expect(native.sync).toHaveBeenCalledOnce()
  expect(process.env.CDXGEN_ALLOWED_COMMANDS).toBe(
    'socket-sea-no-commands-allowed',
  )
  expect(process.env.CDXGEN_PLUGINS_DIR).toMatch(/[/\\]plugins-empty$/u)
})

it('loads the staged generator and writes its SBOM for a valid project', async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), 'socket-worker-bom-'))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  const outputPath = path.join(root, 'bom.json')
  await Promise.all([
    writeFile(path.join(root, 'package.json'), '{}'),
    writeFile(
      path.join(root, 'package-lock.json'),
      '{"lockfileVersion":3,"packages":{"":{}}}',
    ),
  ])
  vi.stubEnv('CDXGEN_PLUGINS_DIR', undefined)
  vi.stubEnv('CDXGEN_ALLOWED_COMMANDS', undefined)
  vi.stubGlobal('fetch', globalThis.fetch)
  const bomJson = { bomFormat: 'CycloneDX', components: [] }
  createNodejsBom.mockResolvedValueOnce({ bomJson })
  worker.socketIpc = { outputPath, projectPath: root, sourceRoot: root }

  await import('../../../../../src/sea/adapters/cdxgen-worker.mts')

  expect(createNodejsBom).toHaveBeenCalledExactlyOnceWith(
    root,
    expect.objectContaining({ installDeps: false, projectType: ['npm'] }),
  )
  expect(JSON.parse(await readFile(outputPath, 'utf8'))).toEqual(bomJson)
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

test('runs on Node 18 without Array.prototype.toSorted', () => {
  assert.equal(process.versions.node.split('.')[0], '18')
  assert.equal(Array.prototype.toSorted, undefined)
})

const installed = process.argv[2]
assert.ok(installed, 'Pass the installed CLI package directory.')
const cliRoot = path.resolve(installed)
const dist = path.join(cliRoot, 'dist/packageurl-js/dist')
const { PackageURL } = await import(
  pathToFileURL(path.join(dist, 'index.js')).href
)

test('parses a qualifier-free PURL from the installed CLI on Node 18', () => {
  const purl = 'pkg:npm/example@1.0.0'
  assert.equal(PackageURL.fromString(purl).toString(), purl)
})

test('exports purlExists on Node 18', async () => {
  const { purlExists } = await import(
    pathToFileURL(path.join(dist, 'exists.js')).href
  )
  assert.equal(typeof purlExists, 'function')
})

test('sorts Package URL qualifiers on Node 18', () => {
  const purl = new PackageURL('npm', '', 'example', '1.0.0', {
    z: 'last',
    a: 'first',
  })
  assert.equal(purl.toString(), 'pkg:npm/example@1.0.0?a=first&z=last')
})

test('loads the packed package-manager wrappers from CommonJS', () => {
  const require = createRequire(path.join(cliRoot, 'package.json'))
  for (const manager of ['npm', 'npx', 'pnpm', 'yarn']) {
    const entry = `./dist/shadow-${manager}-bin.js`
    assert.equal(typeof require(entry), 'function', entry)
  }
})

test('opens scan help from the packed CLI', () => {
  const manifest = JSON.parse(
    readFileSync(path.join(cliRoot, 'package.json'), 'utf8'),
  )
  const stdout = execFileSync(
    process.execPath,
    [path.join(cliRoot, manifest.bin.socket), 'scan', '--help'],
    {
      cwd: cliRoot,
      encoding: 'utf8',
      env: { ...process.env, NO_UPDATE_NOTIFIER: '1', SOCKET_CLI_CONFIG: '{}' },
      timeout: 10_000,
    },
  )
  assert.match(stdout, /socket scan/)
})

test('exports SocketSdk and createUserAgentFromPkgJson on Node 18', async () => {
  const sdkModule = import('@socketsecurity/sdk')
  await assert.doesNotReject(sdkModule)
  const { SocketSdk, createUserAgentFromPkgJson } = await sdkModule
  assert.equal(typeof SocketSdk, 'function')
  assert.equal(typeof createUserAgentFromPkgJson, 'function')
})

import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

test('runs on Node 18 without Array.prototype.toSorted', () => {
  assert.equal(process.versions.node.split('.')[0], '18')
  assert.equal(Array.prototype.toSorted, undefined)
})

const cliRoot = process.argv[2]
assert.ok(cliRoot, 'Pass the installed CLI package directory.')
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

test('exports SocketSdk and createUserAgentFromPkgJson on Node 18', async () => {
  const sdkModule = import('@socketsecurity/sdk')
  await assert.doesNotReject(sdkModule)
  const { SocketSdk, createUserAgentFromPkgJson } = await sdkModule
  assert.equal(typeof SocketSdk, 'function')
  assert.equal(typeof createUserAgentFromPkgJson, 'function')
})

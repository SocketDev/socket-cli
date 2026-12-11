import assert from 'node:assert/strict'
import { test } from 'node:test'

test('runs on Node 18 without Array.prototype.toSorted', () => {
  assert.equal(process.versions.node.split('.')[0], '18')
  assert.equal(Array.prototype.toSorted, undefined)
})

test('exports PackageURL on Node 18', async () => {
  const packageUrlModule = import('@socketregistry/packageurl-js')
  await assert.doesNotReject(packageUrlModule)
  const { PackageURL } = await packageUrlModule
  assert.equal(typeof PackageURL, 'function')
})

test('exports purlExists on Node 18', async () => {
  const existsModule = import('@socketregistry/packageurl-js/exists')
  await assert.doesNotReject(existsModule)
  const { purlExists } = await existsModule
  assert.equal(typeof purlExists, 'function')
})

test('sorts Package URL qualifiers on Node 18', async () => {
  const { PackageURL } = await import('@socketregistry/packageurl-js')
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

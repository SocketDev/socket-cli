import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'

import type { Server } from 'node:http'

export type LocalNpmRegistry = {
  close: () => Promise<void>
  setVersions: (name: string, versions: string[]) => void
  url: string
}

function tarEntry(name: string, content: string): Buffer {
  const data = Buffer.from(content)
  const header = Buffer.alloc(512)
  header.write(name, 0)
  header.write('0000644\0', 100)
  header.write('0000000\0', 108)
  header.write('0000000\0', 116)
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
  header.write('00000000000\0', 136)
  header.write('        ', 148)
  header.write('0', 156)
  header.write('ustar\0', 257)
  header.write('00', 263)
  let checksum = 0
  for (const byte of header) {
    checksum += byte
  }
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148)
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512)
  return Buffer.concat([header, data, padding])
}

function packTarball(manifest: { name: string; version: string }): Buffer {
  return gzipSync(
    Buffer.concat([
      tarEntry('package/package.json', JSON.stringify(manifest)),
      tarEntry('package/index.js', 'module.exports = 1\n'),
      Buffer.alloc(1024),
    ]),
  )
}

/**
 * Serve unscoped packages from memory, so package managers resolve and
 * install without reaching a public registry.
 */
export async function startLocalNpmRegistry(): Promise<LocalNpmRegistry> {
  const packages = new Map<string, string[]>()
  const tarballs = new Map<string, Buffer>()
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', registryUrl)
    const tarball = tarballs.get(url.pathname)
    if (tarball) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(tarball)
      return
    }
    const name = decodeURIComponent(url.pathname.slice(1))
    const versions = packages.get(name)
    if (!versions) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    const packument: {
      'dist-tags': { latest: string }
      name: string
      versions: { [version: string]: unknown }
    } = { 'dist-tags': { latest: versions.at(-1)! }, name, versions: {} }
    for (const version of versions) {
      const manifest = { name, version }
      const tarballPath = `/${name}/-/${name}-${version}.tgz`
      const buffer = packTarball(manifest)
      tarballs.set(tarballPath, buffer)
      packument.versions[version] = {
        ...manifest,
        dist: {
          integrity: `sha512-${createHash('sha512').update(buffer).digest('base64')}`,
          tarball: new URL(tarballPath, registryUrl).href,
        },
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(packument))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing local registry address')
  }
  const registryUrl = `http://127.0.0.1:${address.port}/`
  return {
    close: async () => {
      server.closeAllConnections()
      await server[Symbol.asyncDispose]()
    },
    setVersions: (name, versions) => {
      packages.set(name, versions)
    },
    url: registryUrl,
  }
}

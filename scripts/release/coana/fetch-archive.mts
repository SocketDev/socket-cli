import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'

import { COANA_CI_ORG, METADATA, parseMetadata } from './inputs.mts'
import packageJson from '../../../package.json' with { type: 'json' }
import {
  coanaArchiveUrl,
  coanaArtifactsRequest,
  parseCoanaArtifacts,
} from '../../../src/utils/coana/artifacts.mts'
import { isMainModule } from '../../lib/is-main-module.mts'
import { runMain } from '../../lib/run-main.mts'

const apiUrl = 'https://api.socket.dev/v0/'

export async function fetchCoanaArchive(
  pin: ReturnType<typeof parseMetadata>,
  token: string,
  request = fetch,
): Promise<Buffer> {
  if (!token) {
    throw new Error('The Socket CLI CI token is unavailable.')
  }

  const { body, method, path } = coanaArtifactsRequest(
    COANA_CI_ORG,
    pin.version,
  )
  const response = await request(apiUrl + path, {
    body: JSON.stringify(body),
    headers: {
      Authorization: `Basic ${Buffer.from(token + ':').toString('base64')}`,
      'Content-Type': 'application/json',
    },
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  }).catch(() => {
    throw new Error('Could not reach the Socket Coana artifact API.')
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(
      `The Socket Coana artifact API returned HTTP ${response.status}.`,
    )
  }
  const metadata = parseCoanaArtifacts(
    await response.json().catch(() => undefined),
  )
  if (!metadata) {
    throw new Error('Socket returned invalid Coana artifact metadata.')
  }
  const { cli, version } = metadata
  if (
    version !== pin.version ||
    cli.size !== pin.size ||
    cli.sha256 !== pin.sha256
  ) {
    throw new Error(
      'Socket returned Coana metadata that does not match the release pin.',
    )
  }

  const { url } = cli
  const expectedArchiveUrl = coanaArchiveUrl(pin.sha256)
  if (url.href.split('?')[0] !== expectedArchiveUrl) {
    throw new Error('Socket returned an unexpected Coana archive URL.')
  }
  // Use a separate request so Socket credentials never reach the storage host.
  const download = await request(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  }).catch(() => {
    throw new Error('Could not reach Coana archive storage.')
  })
  if (!download.ok || !download.body) {
    await download.body?.cancel()
    throw new Error(
      `Coana archive storage did not return a file (HTTP ${download.status}).`,
    )
  }

  const archive = Buffer.alloc(pin.size)
  let received = 0
  try {
    for await (const chunk of download.body) {
      const offset = received
      received += chunk.length
      if (received > pin.size) {
        break
      }
      archive.set(chunk, offset)
    }
  } catch {
    throw new Error('The Coana archive download was interrupted.')
  }
  if (received > pin.size) {
    throw new Error('Coana archive is larger than the release pin.')
  }
  if (
    received !== pin.size ||
    createHash('sha256').update(archive).digest('hex') !== pin.sha256
  ) {
    throw new Error('Coana archive does not match the release pin.')
  }
  return archive
}

export async function main() {
  const [output, ...extra] = process.argv.slice(2)
  if (!output || extra.length) {
    throw new Error('Pass one output path for the Coana archive.')
  }
  const pin = parseMetadata(
    packageJson.socket.build.dependencies.coana,
    METADATA,
  )
  const archive = await fetchCoanaArchive(
    pin,
    process.env['SOCKET_CLI_API_TOKEN'] ?? '',
  )
  await writeFile(output, archive, { flag: 'wx' })
}

if (isMainModule(import.meta.url)) {
  runMain(main, {
    describe: 'Gets the pinned Coana archive from the Socket API.',
    help: 'Usage: node scripts/release/coana/fetch-archive.mts <output>',
  })
}

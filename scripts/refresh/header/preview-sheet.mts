import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { brotliDecompressSync, gzipSync } from 'node:zlib'

import {
  compactPng,
  sheetPatch,
} from '../../../src/utils/terminal/header/art.mts'
import { sheetUrl } from '../../../src/utils/terminal/header/sheet.mts'
import sprites from '../../../src/utils/terminal/header/sprites.generated.json' with {
  type: 'json',
}

import type { ServerResponse } from 'node:http'

let png: Promise<string> | undefined
let assets: Promise<string> | undefined
let sheets: ReturnType<typeof createPreviewSheets> | undefined
let masks: string | undefined

// Opt in only when the client explicitly accepts gzip.
export function acceptsGzip(header = '') {
  return header.split(',').some(entry => {
    const match = /^gzip(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/iu.exec(
      entry.trim(),
    )
    return match && Number(match[1] ?? 1) > 0
  })
}

export function browserBlocks(blocks: string[]) {
  return blocks.map(block =>
    gzipSync(brotliDecompressSync(Buffer.from(block, 'base64'))).toString(
      'base64',
    ),
  )
}

// Standalone files support offline playback. Browsers can stream gzip.
export function previewMasks() {
  const { frameCount, framesPerBlock, shield, word } = sprites.masks
  return (masks ??= JSON.stringify({
    frameCount,
    framesPerBlock,
    shield: browserBlocks(shield),
    word: browserBlocks(word),
  }))
}

export function readPreviewSheet() {
  return (png ??= readFile(sheetUrl, 'base64'))
}

export function previewAnimationAssets() {
  return (assets ??= readPreviewSheet().then(
    encoded =>
      `<script type="application/json" id="header-masks" data-inline>${previewMasks()}</script>` +
      `<script type="application/octet-stream" id="header-sheet" data-inline>${encoded}</script>`,
  ))
}

export function previewSheets() {
  return (sheets ??= createPreviewSheets())
}

// Standalone files keep the embedded sheet. On localhost the browser can
// reuse the PNG and masks across pages and skip both when motion is off.
export async function createPreviewSheets() {
  const inline = await previewAnimationAssets()
  const marker = inline.slice(0, inline.indexOf('>') + 1)
  let embedded: Buffer | undefined
  let compressedMasks: Buffer | undefined
  const full = await readPreviewSheet()
  const patch = sheetPatch(sprites.crops, 60)
  const files = new Map<string, { bytes: Buffer; type: string }>()
  function register(bytes: Buffer, type: 'png' | 'json') {
    const hash = createHash('sha256').update(bytes).digest('hex')
    const path = '/preview/sheet-' + hash + '.' + type
    files.set(path, {
      bytes,
      type: type === 'png' ? 'image/png' : 'application/json',
    })
    return path
  }
  const large = register(Buffer.from(full, 'base64'), 'png')
  const small = patch
    ? register(Buffer.from(compactPng(full, patch), 'base64'), 'png')
    : large
  const maskUrl = register(Buffer.from(previewMasks()), 'json')
  const linked =
    `<script type="application/json" id="header-masks" data-src="${maskUrl}"></script>` +
    `<script type="application/octet-stream" id="header-sheet" data-full="${large}" data-compact="${small}"></script>`
  return {
    link(html: string | Buffer) {
      // Skip decoding several MB of Base64 when reading a standalone file.
      if (Buffer.isBuffer(html)) {
        embedded ??= Buffer.from(inline)
        const start = html.indexOf(marker)
        const end = start + embedded.length
        if (start >= 0 && html.subarray(start, end).equals(embedded)) {
          return (
            html.toString('utf8', 0, start) +
            linked +
            html.toString('utf8', end)
          )
        }
        return html.toString('utf8')
      }
      // Leave a page from a different build intact.
      return html.replace(inline, linked)
    },
    send(url: string, response: ServerResponse) {
      const file = files.get(url)
      if (!file) {
        return false
      }
      const masks = url === maskUrl
      const encoded =
        masks && acceptsGzip(response.req.headers['accept-encoding'])
      const body = encoded
        ? (compressedMasks ??= gzipSync(file.bytes))
        : file.bytes
      response
        .writeHead(200, {
          'Content-Type': file.type,
          'Content-Length': body.length,
          ...(masks && { Vary: 'Accept-Encoding' }),
          ...(encoded && { 'Content-Encoding': 'gzip' }),
          'Cache-Control': 'private, max-age=31536000, immutable',
        })
        .end(body)
      return true
    },
  }
}

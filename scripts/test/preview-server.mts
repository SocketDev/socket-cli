import { createServer } from 'node:http'

import { onTestFinished } from 'vitest'

import { previewSheets } from '../refresh/header/preview-sheet.mts'

// Keep a shared origin for storage. Serve the large previews directly so
// Playwright need not send each page through the debugger on every reload.
export async function servePreviews(
  pages: ReadonlyMap<string, string>,
  cleanup: typeof onTestFinished = onTestFinished,
) {
  const sheets = await previewSheets()
  const linked = new Map<string, Buffer>()
  const server = createServer((request, response) => {
    const url = request.url ?? ''
    if (request.method === 'GET' && sheets.send(url, response)) {
      return
    }
    const html = pages.get(url)
    if (html === undefined) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'self' data: blob: 'unsafe-inline'; connect-src 'self'",
    })
    let body = linked.get(url)
    if (!body) {
      body = Buffer.from(sheets.link(html))
      linked.set(url, body)
    }
    response.end(body)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  cleanup(() => {
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Preview server did not start')
  }
  return `http://127.0.0.1:${address.port}`
}

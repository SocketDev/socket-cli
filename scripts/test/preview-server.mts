import { createServer } from 'node:http'

import { onTestFinished } from 'vitest'

// Keep a shared origin for storage. Serve the large previews directly so
// Playwright need not send each page through the debugger on every reload.
export async function servePreviews(pages: ReadonlyMap<string, string>) {
  const server = createServer((request, response) => {
    const html = pages.get(request.url ?? '')
    if (html === undefined) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'self' data: blob: 'unsafe-inline'; connect-src 'none'",
    })
    response.end(html)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  onTestFinished(() => {
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Preview server did not start')
  }
  return `http://127.0.0.1:${address.port}`
}

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseDesign } from './design.mts'

export function createEditorServer(editor: string, help: string) {
  const directory = fileURLToPath(
    new URL('../../../build/header-designs/', import.meta.url),
  )
  return createServer(async (req, res) => {
    const host = req.headers.host ?? ''
    if (!/^(?:127\.0\.0\.1|(?:[\w-]+\.)*localhost)(?::\d+)?$/i.test(host)) {
      res.writeHead(403).end()
      return
    }
    try {
      if (req.method === 'POST' && req.url === '/save-design') {
        // Only accept a same-origin JSON submission from the local preview.
        if (
          ![`http://${host}`, `https://${host}`].includes(
            req.headers.origin ?? '',
          ) ||
          req.headers['content-type'] !== 'application/json'
        ) {
          res.writeHead(403).end()
          return
        }
        let json = ''
        for await (const chunk of req.setEncoding('utf8')) {
          json += chunk
          if (json.length > 660 * 1024) {
            res.writeHead(413).end()
            return
          }
        }
        let design
        try {
          design = parseDesign(json)
        } catch {
          res.writeHead(400).end()
          return
        }
        await mkdir(directory, { recursive: true })
        const file = path.join(directory, `design-${randomUUID()}.json`)
        await writeFile(file, JSON.stringify(design, null, 2) + '\n', {
          flag: 'wx',
        })
        res
          .writeHead(201, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ file }))
        return
      }

      const helpPath = '/preview/command/help.html'
      if (
        req.method === 'GET' &&
        (req.url === '/preview' || req.url === '/preview/')
      ) {
        res.writeHead(302, { Location: helpPath }).end()
        return
      }
      const isEditor = [
        '/designer/header.html',
        '/logo-options.html',
        '/header-logo.html',
      ].includes(req.url ?? '')
      if (req.method !== 'GET' || (!isEditor && req.url !== helpPath)) {
        res.writeHead(404).end()
        return
      }
      const html = await readFile(isEditor ? editor : help, 'utf8')
      res
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        .end(
          isEditor
            ? html.replace(
                '<html lang="en">',
                '<html lang="en" data-save-endpoint="/save-design">',
              )
            : html,
        )
    } catch {
      res.writeHead(500).end()
    }
  })
}

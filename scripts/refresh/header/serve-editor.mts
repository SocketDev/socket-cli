import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import { parseDesign } from './design.mts'
import { acceptsGzip, previewSheets } from './preview-sheet.mts'

const compress = promisify(gzip)

type PreviewPage = {
  path: string
  title: string
  file: string
  flag?: string | undefined
}

export function reportPage(directory: string, command: string, flag?: string) {
  const base = command.replaceAll(' ', '/')
  const route = flag ? `${base}/${flag.slice(2)}` : base
  return {
    path: `/preview/command/${route}.html`,
    title: `socket ${command}`,
    flag,
    file: path.join(directory, `${route}.generated.html`),
  }
}

export function previewMenu(
  commands: PreviewPage[],
  designers: PreviewPage[],
  current: PreviewPage,
) {
  const link = (page: PreviewPage) =>
    `<a href="${page.path}"${page === current ? ' aria-current="page"' : ''}>${page.flag ?? page.title}</a>`
  const groups = new Map<string, PreviewPage[]>()
  for (const page of commands) {
    const group = groups.get(page.title) ?? []
    group.push(page)
    groups.set(page.title, group)
  }
  const mockups = Array.from(groups, ([title, pages]) => {
    const flags = pages.filter(page => page.flag)
    const links = pages
      .filter(page => !page.flag)
      .map(link)
      .join('')
    if (!flags.length) {
      return links
    }
    return `${links}<details${flags.includes(current) ? ' open' : ''}>
      <summary>${title}</summary>
      ${flags.map(link).join('')}
    </details>`
  })
  return `<div class="preview-tools preview-menu">
    <button type="button" popovertarget="preview-links" aria-label="Preview menu" title="Preview menu">
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 5h18M3 12h18M3 19h18"/></svg>
    </button>
  </div>
  <nav id="preview-links" class="terminal-scroll" popover aria-label="Previews">
    <div role="group" aria-labelledby="designers">
      <strong id="designers">Designers</strong>
      ${designers.map(link).join('')}
    </div>
    <div role="group" aria-labelledby="command-mockups">
      <strong id="command-mockups">Mockups</strong>
      ${mockups.join('')}
    </div>
  </nav>`
}

export function createEditorServer(
  editor: string,
  help: string,
  reports: PreviewPage[],
) {
  const home = {
    path: '/preview/command/help.html',
    title: 'socket --help',
    file: help,
  }
  const designer = {
    path: '/designer/header.html',
    title: 'Header',
    file: editor,
  }
  const commands = [home, ...reports].sort((a, b) =>
    a.title.localeCompare(b.title),
  )
  const designers = [designer]
  const pages = [...commands, ...designers]
  // Cache one linked page per route. A rebuild can replace a file or
  // overwrite it in place while this server is still running.
  const cache = new Map<
    PreviewPage,
    {
      revision: string
      html: Buffer
      gzip?: Buffer
    }
  >()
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
        const directory = await mkdtemp(path.join(os.tmpdir(), 'socket-cli-'))
        const headerDirectory = path.join(directory, 'design', 'header')
        await mkdir(headerDirectory, { recursive: true })
        const file = path.join(headerDirectory, 'design.json')
        await writeFile(file, JSON.stringify(design, null, 2) + '\n', {
          flag: 'wx',
          mode: 0o600,
        })
        res
          .writeHead(201, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ file }))
        return
      }

      const url = req.url ?? ''
      if (
        req.method === 'GET' &&
        ['/', '/preview', '/preview/'].includes(url)
      ) {
        res.writeHead(302, { Location: home.path }).end()
        return
      }
      const sheets = await previewSheets()
      if (req.method === 'GET' && sheets.send(url, res)) {
        return
      }
      const page = ['/logo-options.html', '/header-logo.html'].includes(url)
        ? designer
        : pages.find(item => item.path === url)
      if (req.method !== 'GET' || !page) {
        res.writeHead(404).end()
        return
      }
      const { ctimeNs, ino, mtimeNs, size } = await stat(page.file, {
        bigint: true,
      })
      const revision = [ino, size, mtimeNs, ctimeNs].join('/')
      let entry = cache.get(page)
      if (entry?.revision !== revision) {
        let html = sheets.link(await readFile(page.file))
        if (page === designer) {
          html = html.replace(
            '<html lang="en">',
            '<html lang="en" data-save-endpoint="/save-design">',
          )
        }
        html = html.replace(
          '<body>',
          () => '<body>' + previewMenu(commands, designers, page),
        )
        entry = { revision, html: Buffer.from(html) }
        cache.set(page, entry)
      }
      const encoded = acceptsGzip(req.headers['accept-encoding'])
      const body = encoded
        ? (entry.gzip ??= await compress(entry.html))
        : entry.html
      res
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          Vary: 'Accept-Encoding',
          ...(encoded && { 'Content-Encoding': 'gzip' }),
        })
        .end(body)
    } catch {
      res.writeHead(500).end()
    }
  })
}

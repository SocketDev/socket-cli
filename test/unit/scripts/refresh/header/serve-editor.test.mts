import { once } from 'node:events'
import { readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import { designPath } from '../../../../../scripts/refresh/header/artwork.mts'
import { parseDesign } from '../../../../../scripts/refresh/header/design.mts'
import { createEditorServer } from '../../../../../scripts/refresh/header/serve-editor.mts'

it(
  'saves the header design in its own system temp directory',
  { timeout: 15_000 },
  async () => {
    const server = createEditorServer('', '', [])
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    let directory: string | undefined
    try {
      await listening
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected a loopback port for the header editor.')
      }
      const origin = `http://127.0.0.1:${address.port}`
      const body = await readFile(designPath, 'utf8')
      const response = await fetch(`${origin}/save-design`, {
        body,
        headers: { 'Content-Type': 'application/json', Origin: origin },
        method: 'POST',
        signal: AbortSignal.timeout(5000),
      })
      expect(response.status).toBe(201)
      const { file } = (await response.json()) as { file: string }
      const [temp, saved] = await Promise.all([
        realpath(tmpdir()),
        realpath(file),
      ])
      const parts = path.relative(temp, saved).split(path.sep)
      expect(parts).toEqual([
        expect.stringMatching(/^socket-cli-[^/\\]+$/u),
        'design',
        'header',
        'design.json',
      ])
      directory = path.join(temp, parts[0]!)
      expect(JSON.parse(await readFile(saved, 'utf8'))).toEqual(
        parseDesign(body),
      )
    } finally {
      try {
        server.closeAllConnections()
        await server[Symbol.asyncDispose]()
      } finally {
        if (directory) {
          await rm(directory, { force: true, recursive: true })
        }
      }
    }
  },
)

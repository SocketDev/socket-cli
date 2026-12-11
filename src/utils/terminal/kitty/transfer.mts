import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { shareImage } from './memory.mts'
import { isMac, isSshSession } from '../session.mts'

import type { CliRenderer } from '@opentui/core'

type Graphics = {
  readonly sheet: Uint8Array
  readonly sheetId: number
  upload(name?: string, medium?: 's' | 't'): string
}
type Terminal = Pick<
  CliRenderer,
  'isDestroyed' | 'prependInputHandler' | 'removeInputHandler' | 'once' | 'off'
>

// Remote hosts and multiplexers may not share the terminal’s filesystem.
export function supportsLocalImages(env: NodeJS.ProcessEnv) {
  if (
    !isMac ||
    env['TERM_PROGRAM'] !== 'iTerm.app' ||
    isSshSession(env) ||
    env['STY'] ||
    env['TMUX']
  ) {
    return false
  }
  // Require a version verified with both Kitty t=s and t=t.
  const [major = 0, minor = 0, patch = 0] = (env['TERM_PROGRAM_VERSION'] ?? '')
    .split('.')
    .map(Number)
  return (
    major > 3 || (major === 3 && (minor > 7 || (minor === 7 && patch >= 10)))
  )
}

async function sendLocal(
  renderer: Terminal,
  graphics: Graphics,
  output: NodeJS.WritableStream,
) {
  const sheet = graphics.sheet
  const shared = shareImage(sheet)
  let dir: string | undefined
  try {
    let name = shared?.name
    if (!name) {
      // iTerm requires this marker and unlinks the file when it opens it.
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tty-graphics-protocol-'))
      name = path.join(dir, 'sheet.png')
      await fs.writeFile(name, sheet, { mode: 0o600, flag: 'wx' })
    }
    if (renderer.isDestroyed) {
      return false
    }
    const prefix = '\x1b_Gi=' + graphics.sheetId + ';'
    return await new Promise<boolean>(resolve => {
      function finish(ok: boolean) {
        clearTimeout(timer)
        renderer.off('destroy', cancel)
        renderer.removeInputHandler(reply)
        resolve(ok)
      }
      const cancel = () => finish(false)
      function reply(input: string) {
        if (!input.startsWith(prefix)) {
          return false
        }
        finish(input === prefix + 'OK\x1b\\')
        return true
      }
      // A silent terminal must not stall the animation. Fall back to
      // direct chunks if it never acknowledges this image ID.
      const timer = setTimeout(cancel, 500)
      renderer.once('destroy', cancel)
      renderer.prependInputHandler(reply)
      try {
        output.write(graphics.upload(name, shared ? 's' : 't'))
      } catch {
        cancel()
      }
    })
  } finally {
    // Also remove unread files after a rejection, timeout or early exit.
    shared?.release()
    if (dir) {
      await fs.rm(dir, { force: true, recursive: true }).catch(() => {})
    }
  }
}

export async function transferSheet(
  renderer: Terminal,
  graphics: Graphics,
  env: NodeJS.ProcessEnv,
  output: NodeJS.WritableStream = process.stderr,
) {
  if (supportsLocalImages(env)) {
    if (await sendLocal(renderer, graphics, output).catch(() => false)) {
      return
    }
  }
  if (!renderer.isDestroyed) {
    await new Promise<void>(resolve =>
      output.write(graphics.upload(), () => resolve()),
    )
  }
}

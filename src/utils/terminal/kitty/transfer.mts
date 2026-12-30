import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { deleteInlineImage } from './commands.mts'
import { shareImage } from './memory.mts'
import { isMac, isSshSession } from '../session.mts'

import type { CliRenderer } from '@opentui/core'

type Graphics = {
  readonly sheet: Buffer
  readonly sheetId: number
  prepareLights?: () => string
  useSharedLights?: (share: typeof shareImage) => void
  upload(sheet: Buffer): string
  markLocalUploaded?: () => void
  uploadLocal(name: string, medium: 's' | 't'): string
}
type Terminal = Pick<
  CliRenderer,
  'isDestroyed' | 'prependInputHandler' | 'removeInputHandler' | 'once' | 'off'
>

const unavailableLocalOutputs = new WeakSet<NodeJS.WritableStream>()

// Remote hosts and multiplexers may not share the terminal’s filesystem.
export function supportsLocalImages(
  env: NodeJS.ProcessEnv,
  output: NodeJS.WritableStream = process.stderr,
) {
  if (
    unavailableLocalOutputs.has(output) ||
    env['SOCKET_CLI_KITTY_DIRECT_ONLY'] === '1' ||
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
  sheet: Buffer,
) {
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
    const accepted = await new Promise<boolean>(resolve => {
      function finish(ok: boolean) {
        clearTimeout(timer)
        renderer.off('destroy', cancel)
        renderer.removeInputHandler(reply)
        resolve(ok)
      }
      function cancel() {
        finish(false)
        // The image may be loaded even if the reply never reached us.
        try {
          output.write(deleteInlineImage(graphics.sheetId, true))
        } catch {
          // The output may already be closed.
        }
      }
      function reply(input: string) {
        if (!input.startsWith(prefix) || !input.endsWith('\x1b\\')) {
          return false
        }
        const ok = input === prefix + 'OK\x1b\\'
        if (ok) {
          graphics.markLocalUploaded?.()
        } else {
          unavailableLocalOutputs.add(output)
        }
        finish(ok)
        return true
      }
      // A silent terminal must not stall the animation. Fall back to
      // direct chunks if it never acknowledges this image ID.
      const timer = setTimeout(() => {
        unavailableLocalOutputs.add(output)
        cancel()
      }, 500)
      renderer.once('destroy', cancel)
      renderer.prependInputHandler(reply)
      try {
        output.write(graphics.uploadLocal(name, shared ? 's' : 't'))
      } catch {
        finish(false)
      }
    })
    if (accepted && shared && !renderer.isDestroyed) {
      graphics.useSharedLights?.(shareImage)
    }
    return accepted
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
  if (renderer.isDestroyed) {
    return
  }
  // A rejected local transfer can reuse the same bytes for direct chunks.
  const sheet = graphics.sheet
  const local =
    supportsLocalImages(env, output) &&
    (await sendLocal(renderer, graphics, output, sheet).catch(() => false))
  if (renderer.isDestroyed) {
    return
  }
  const upload =
    (local ? '' : graphics.upload(sheet)) + (graphics.prepareLights?.() ?? '')
  if (upload) {
    await new Promise<void>(resolve => output.write(upload, () => resolve()))
  }
}

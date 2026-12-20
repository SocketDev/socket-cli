import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { isSea } from './runtime.mts'
import { isSshSession } from '../utils/terminal/session.mts'

import type { CliRenderer } from '@opentui/core'

const run = promisify(execFile)
const open = new WeakSet<CliRenderer>()

export async function pickDestination(renderer: CliRenderer, csv?: string) {
  if (renderer.isDestroyed || open.has(renderer)) {
    return undefined
  }
  if (
    isSshSession(process.env) ||
    (process.platform === 'linux' &&
      !process.env['DISPLAY'] &&
      !process.env['WAYLAND_DISPLAY'])
  ) {
    throw new Error(
      'Open Socket in a desktop session to choose a file or folder.',
    )
  }
  // A modal native call blocks its thread. AppKit also requires the main
  // thread, so run the same Socket executable in a short-lived process.
  const controller = new AbortController()
  const abort = () => controller.abort()
  open.add(renderer)
  renderer.once('destroy', abort)
  try {
    // In the developer preview the executable is Node itself.
    const args = isSea()
      ? ['sea', 'save-dialog']
      : [fileURLToPath(new URL('./dialog/index.mts', import.meta.url))]
    if (csv) {
      args.push(csv)
    }
    const { stdout } = await run(process.execPath, args, {
      signal: controller.signal,
      windowsHide: true,
    }).catch(() => {
      if (controller.signal.aborted) {
        return { stdout: '' }
      }
      throw new Error(
        process.platform === 'linux'
          ? 'Could not open the file picker. Check your desktop session and GTK 3 installation.'
          : 'Could not open the file picker. Try again from your desktop.',
      )
    })
    if (!stdout || renderer.isDestroyed) {
      return undefined
    }
    if (!path.isAbsolute(stdout) || /\p{Cc}/u.test(stdout)) {
      throw new Error('Choose a file or folder with a valid path.')
    }
    return stdout
  } finally {
    renderer.off('destroy', abort)
    open.delete(renderer)
  }
}

import { rmSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  cleanupBundledTool,
  getBundledTool,
  getEmbeddedVfsPath,
} from './runtime.mts'
import {
  getLastSeenCommand,
  getReportHeaderDetails,
} from '../utils/meow-with-subcommands.mts'
import {
  clearTerminalHeaderImage,
  getHelpLogo,
  supportsHeaderColor,
  supportsInlineHeader,
} from '../utils/terminal/header/render.mts'
import { getTerminalEnv } from '../utils/terminal/session.mts'

let nativeUi: ReturnType<typeof loadNativeUi> | undefined

async function loadNativeUi() {
  const library = await getBundledTool('opentui')
  const previousPath = process.env['OPENTUI_LIB_PATH']
  process.env['OPENTUI_LIB_PATH'] = library
  try {
    const entrypoint = pathToFileURL(
      getEmbeddedVfsPath('dist/opentui/prompt.mjs'),
    )
    const module = (await import(
      entrypoint.href
    )) as typeof import('./opentui.mts')
    module.openNativePromptLibrary(library, getLastSeenCommand, command => {
      const header = getReportHeaderDetails(command)
      if (!header) {
        return undefined
      }
      const { animate, details } = header
      const env = getTerminalEnv()
      return {
        animate: animate && !env['NO_MOTION'],
        details: details.join('\n'),
        graphics: supportsInlineHeader(details, env)
          ? getHelpLogo()
          : undefined,
        color: supportsHeaderColor(env),
        env,
      }
    })
    process.once('exit', () => {
      try {
        module.closeNativePromptLibrary()
        rmSync(path.dirname(library), { force: true, recursive: true })
      } catch {
        // The OS may still hold the library open during process shutdown.
      }
    })
    return module
  } catch (error) {
    await cleanupBundledTool(library)
    throw error
  } finally {
    if (previousPath === undefined) {
      delete process.env['OPENTUI_LIB_PATH']
    } else {
      process.env['OPENTUI_LIB_PATH'] = previousPath
    }
  }
}

export async function withNativeUi<Result>(
  use: (ui: typeof import('./opentui.mts')) => Promise<Result>,
): Promise<Result> {
  const module = await (nativeUi ??= loadNativeUi().catch(error => {
    nativeUi = undefined
    throw error
  }))
  // iTerm2 can retain Kitty images when OpenTUI enters the alternate screen.
  clearTerminalHeaderImage()
  return await use(module)
}

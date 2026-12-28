// Sync command names and flags after building the native CLI.
// Edit existing descriptions in details.json to keep smart help brief.
// node scripts/refresh/header/help-commands.mts build/sea/socket-darwin-arm64
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import { deprecatedSection } from '../../../src/utils/terminal/help/commands.mts'
import descriptions from '../../../src/utils/terminal/help/details.json' with {
  type: 'json',
}
import { isMainModule } from '../../lib/is-main-module.mts'
import { runMain } from '../../lib/run-main.mts'

import type { ScriptMeta } from '../../lib/run-main.mts'

import type { CommandRows } from '../../../src/utils/terminal/help/commands.mts'

export async function readHelpCatalog(native = true) {
  // The catalog only uses its CLI imports for types. Load the runtime data
  // without expanding the scripts TypeScript project to the command tree.
  const location = new URL(
    '../../../src/utils/terminal/help/catalog.mts',
    import.meta.url,
  )
  const {
    deprecatedHelpCommands,
    helpCatalogForBuild,
  }: {
    helpCatalogForBuild: (native: boolean) => Record<string, CommandRows>
    deprecatedHelpCommands: (native: boolean) => CommandRows
  } = await import(location.href)
  const catalog = helpCatalogForBuild(native)
  return native
    ? catalog
    : { ...catalog, [deprecatedSection]: deprecatedHelpCommands(false) }
}

export function parseCommandHelp(help: string): CommandRows {
  const rows: CommandRows = Object.create(null)
  let sectionIndent = -1
  let previous = ''
  for (const line of help.split(/\r?\n/u)) {
    const text = line.trim()
    if (!text) {
      continue
    }
    // The bundled tools use unindented headings and an optional colon.
    const indent = line.indexOf(text)
    if (/^(?:Commands|Options):?$/u.test(text)) {
      sectionIndent = indent
      previous = ''
    } else if (indent <= sectionIndent) {
      sectionIndent = -1
    } else if (sectionIndent >= 0) {
      const row = /^(.+?)\s{2,}(.+)$/u.exec(text)
      if (row) {
        previous = row[1]!
        rows[previous] = row[2]!
      } else if (previous) {
        rows[previous] += ' ' + text
      }
    }
  }
  if (Object.keys(rows).length === 0) {
    const usage = /\bUsage\s+(?:\$ )?(.+)/u.exec(help)?.[1]
    if (!usage) {
      throw new Error('No commands, options or usage in help output')
    }
    rows['Usage'] = usage
  }
  return rows
}

async function main(): Promise<void> {
  const file = process.argv[2]
  if (!file) {
    throw new Error('Pass the path to the native Socket CLI binary')
  }
  const binary = path.resolve(file)
  const commands: Record<string, CommandRows> = {}
  const catalog = await readHelpCatalog()
  for (const section of Object.values(catalog)) {
    for (const name of Object.keys(section)) {
      const help = execFileSync(binary, [name, '--help', '--no-header'], {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          ...process.env,
          CI: '1',
          NO_COLOR: '1',
          NO_UPDATE_NOTIFIER: '1',
          SOCKET_CLI_CONFIG: '{}',
          SOCKET_CLI_NO_API_TOKEN: '1',
        },
      })
      const existing: CommandRows | undefined =
        descriptions[name as keyof typeof descriptions]
      commands[name] = Object.fromEntries(
        Object.entries(parseCommandHelp(help)).map(([label, description]) => [
          label,
          label === 'Usage' ? description : (existing?.[label] ?? description),
        ]),
      )
    }
  }
  await writeFile(
    new URL('../../../src/utils/terminal/help/details.json', import.meta.url),
    JSON.stringify(commands, null, 2) + '\n',
  )
}

const SCRIPT_META: ScriptMeta = {
  describe: 'reads command help from a native Socket CLI binary',
  help: 'Usage: node scripts/refresh/header/help-commands.mts <native-cli>',
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}

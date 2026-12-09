import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { parse } from 'yaml'

import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'

export function disallowedActionReferences(
  document: unknown,
  localActions?: ReadonlySet<string>,
): string[] {
  if (Array.isArray(document)) {
    return document.flatMap(item =>
      disallowedActionReferences(item, localActions),
    )
  }
  if (document === null || typeof document !== 'object') {
    return []
  }
  const result: string[] = []
  for (const [key, value] of Object.entries(document)) {
    if (
      key === 'uses' &&
      typeof value === 'string' &&
      (!/^\.\/\.github\/actions\/[\da-z][\w.-]*(?:\/[\da-z][\w.-]*)*$/i.test(
        value,
      ) ||
        (localActions !== undefined && !localActions.has(value)))
    ) {
      result.push(value)
    } else {
      result.push(...disallowedActionReferences(value, localActions))
    }
  }
  return result
}

export function checkActionEntry(
  manifest: string,
  field: 'main' | 'pre' | 'post',
  filename: unknown,
): string[] {
  if (typeof filename !== 'string' || !filename) {
    return [`${manifest}: missing runs.${field}`]
  }
  const directory = path.resolve(path.dirname(manifest))
  const entry = path.resolve(directory, filename)
  if (!entry.startsWith(directory + path.sep)) {
    return [
      `${manifest}: runs.${field} must point to a file inside the action directory`,
    ]
  }
  if (!lstatSync(entry, { throwIfNoEntry: false })?.isFile()) {
    return [`${manifest}: cannot find ${filename}`]
  }
  if (realpathSync(entry) !== path.resolve(realpathSync(directory), filename)) {
    return [`${entry}: symbolic links are not permitted`]
  }

  const findings: string[] = []
  const imports = readFileSync(entry, 'utf8').matchAll(
    /\b(?:from|import)\s*(['"])(\.\.?\/[^'"\r\n]+)\1/gu,
  )
  for (const [, , specifier] of imports) {
    if (
      !statSync(path.resolve(path.dirname(entry), specifier!), {
        throwIfNoEntry: false,
      })?.isFile()
    ) {
      findings.push(`${entry}: ${specifier}`)
    }
  }
  return findings
}

export function unresolvedActionImports(
  manifest: string,
  runs?: { using?: string; main?: string; pre?: string; post?: string },
): string[] {
  if (!runs || !/^node\d+$/u.test(runs.using ?? '')) {
    return []
  }
  const fields = ['main', 'pre', 'post'] as const
  return fields.flatMap(field =>
    field === 'main' || Object.hasOwn(runs, field)
      ? checkActionEntry(manifest, field, runs[field])
      : [],
  )
}

export function collectActionFiles(
  directory: string,
  findings: string[],
): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name)
    if (entry.isSymbolicLink()) {
      findings.push(`${filename}: symbolic links are not permitted`)
    } else if (entry.isDirectory()) {
      files.push(...collectActionFiles(filename, findings))
    } else if (entry.isFile() && /\.ya?ml$/.test(entry.name)) {
      files.push(filename)
    }
  }
  return files
}

export function checkWorkflowActions(directory: string): string[] {
  if (lstatSync(directory).isSymbolicLink()) {
    return [`${directory}: symbolic links are not permitted`]
  }
  const findings: string[] = []
  const files = collectActionFiles(directory, findings)
  const manifests = new Set(
    files.filter(file => /^action\.ya?ml$/u.test(path.basename(file))),
  )
  const localActions = new Set(
    [...manifests].map(file => {
      const relative = path
        .relative(directory, path.dirname(file))
        .split(path.sep)
        .join('/')
      return `./.github/${relative}`
    }),
  )
  for (const filename of files) {
    const document = parse(readFileSync(filename, 'utf8'))
    if (manifests.has(filename)) {
      findings.push(...unresolvedActionImports(filename, document?.runs))
    }
    for (const reference of disallowedActionReferences(
      document,
      localActions,
    )) {
      findings.push(`${filename}: ${reference}`)
    }
  }
  return findings
}

export function main(): number {
  const findings = checkWorkflowActions('.github')
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ findings })}\n`)
  } else if (findings.length) {
    process.stderr.write(`${findings.join('\n')}\n`)
  }
  return findings.length ? 1 : 0
}

if (isMainModule(import.meta.url)) {
  runMain(main, {
    describe:
      'Check workflow action references, symbolic links, and local Node action imports',
    help: 'Usage: pnpm run check:actions [--json]',
  })
}

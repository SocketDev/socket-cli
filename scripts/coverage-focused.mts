import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { isMainModule } from './lib/is-main-module.mts'

const repositoryRoot = path.dirname(
  path.dirname(fileURLToPath(import.meta.url)),
)

export async function main(args = process.argv.slice(2)): Promise<void> {
  const normalizedArgs = args[0] === '--' ? args.slice(1) : args
  const separator = normalizedArgs.indexOf('--')
  const testFiles =
    separator === -1 ? normalizedArgs : normalizedArgs.slice(0, separator)
  const vitestArgs = separator === -1 ? [] : normalizedArgs.slice(separator + 1)
  if (testFiles.length === 0) {
    throw new Error('Pass one or more test file paths before --')
  }

  const safeName = testFiles
    .map(file => path.basename(file).replace(/[^A-Za-z0-9._-]/g, '_'))
    .join('__')
  const reportDirectory = path.join(
    repositoryRoot,
    'coverage-granular',
    safeName,
  )
  await mkdir(reportDirectory, { recursive: true })

  const child = spawn(
    'pnpm',
    [
      'exec',
      'dotenvx',
      '-q',
      'run',
      '-f',
      '.env.test',
      '--',
      'vitest',
      'run',
      '--config',
      '.config/vitest.config.mts',
      '--coverage',
      '--coverage.reportsDirectory',
      reportDirectory,
      ...vitestArgs,
      ...testFiles,
    ],
    { cwd: repositoryRoot, stdio: 'inherit' },
  )
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', value => resolve(value ?? 1))
  })
  if (code !== 0) {
    process.exitCode = code
    return
  }
  process.stdout.write(
    `Granular coverage report: ${path.join(reportDirectory, 'coverage-final.json')}\n`,
  )
}

if (isMainModule(import.meta.url)) {
  await main()
}

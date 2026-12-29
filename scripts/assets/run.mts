import { execFileSync } from 'node:child_process'
import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { optimizeLosslessPng } from './codecs/oxipng.mts'
import { PngQualityError, isSlimdeerPng } from './codecs/png-format.mts'
import { writeAssetAtomically } from './codecs/write.mts'
import { optimizeSvgAsset } from './svg.mts'
import { sheetUrl } from '../../src/utils/terminal/header/sheet.mts'
import { checkHelpRows, helpRowsFile } from '../lib/help-rows.mts'
import { isMainModule } from '../lib/is-main-module.mts'
import { runMain } from '../lib/run-main.mts'
import { logoSource } from '../refresh/header/artwork.mts'
import {
  checkHeaderGleam,
  headerSources,
  headerSprites,
  refreshHeaderGleam,
} from '../refresh/header/gleam.mts'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const headerAssets = new Set<string>([
  logoSource,
  ...headerSources,
  path.relative(repoRoot, fileURLToPath(sheetUrl)).split(path.sep).join('/'),
  headerSprites,
])

// Git includes new, non-ignored art anywhere in the checkout and skips build output.
export function listImageAssets(root: string): string[] {
  return execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--deduplicate',
      '--',
      ':(icase,glob)**/*.png',
      ':(icase,glob)**/*.svg',
    ],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter(Boolean)
    .sort()
}

export async function optimizeAsset(
  file: string,
  source: Buffer,
  lossless: boolean,
) {
  if (path.extname(file).toLowerCase() === '.svg') {
    return await optimizeSvgAsset(source)
  }
  if (isSlimdeerPng(source)) {
    return source
  }
  if (
    // Visual tests compare exact pixels, even in small reference strips.
    lossless ||
    file.startsWith('test/fixtures/') ||
    file.split('/').some(dir => dir === 'snapshots' || dir === '__snapshots__')
  ) {
    return await optimizeLosslessPng(source)
  }
  const { optimizePerceptualPng } = await import('./png.mts')
  let best = source
  let rejection: PngQualityError | undefined
  // Each encoder checks its own output against the original. Lossless wins ties.
  for (const optimize of [optimizeLosslessPng, optimizePerceptualPng]) {
    try {
      // eslint-disable-next-line no-await-in-loop -- Bound memory to one encoder at a time.
      const verified = await optimize(source)
      if (verified.length < best.length) {
        best = verified
      }
    } catch (error) {
      if (!(error instanceof PngQualityError)) {
        throw error
      }
      rejection = error
    }
  }
  if (best === source && rejection) {
    throw rejection
  }
  return best
}

export async function checkImageFile(
  root: string,
  file: string,
  lossless: boolean,
  write: boolean,
) {
  const location = path.join(root, file)
  const stat = await lstat(location).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
  if (!stat?.isFile() || (await realpath(location)) !== location) {
    return 'skipped'
  }
  const source = await readFile(location)
  const candidate = await optimizeAsset(file, source, lossless)
  if (candidate.length >= source.length) {
    return 'unchanged'
  }
  if (write) {
    await writeAssetAtomically(location, candidate)
  }
  console.log(`${file}: ${source.length} → ${candidate.length} bytes`)
  return 'smaller'
}

export async function runAssetCheck(args: string[]): Promise<number> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { write: { type: 'boolean' }, lossless: { type: 'boolean' } },
  })
  const root = await realpath(repoRoot)
  const requested = positionals.map(file =>
    path.relative(root, path.resolve(file)).split(path.sep).join('/'),
  )
  const files = [...listImageAssets(root), headerSprites, helpRowsFile]
  for (const name of requested) {
    if (
      !files.some(file => file === name || file.startsWith(name + '/') || !name)
    ) {
      throw new Error(`No image assets found at ${name}.`)
    }
  }
  const selected = files.filter(
    file =>
      !requested.length ||
      requested.some(
        name => !name || file === name || file.startsWith(name + '/'),
      ),
  )
  let checked = 0
  if (selected.includes(helpRowsFile)) {
    checked += 1
    checkHelpRows()
    console.log('Verified Help rows in both themes.')
  }
  let changed = 0
  let failed = false
  for (const file of selected) {
    if (file === helpRowsFile || headerAssets.has(file)) {
      continue
    }
    try {
      // Process one image at a time to bound decoded pixel and WASM memory.
      // eslint-disable-next-line no-await-in-loop
      const status = await checkImageFile(
        root,
        file,
        !!values.lossless,
        !!values.write,
      )
      if (status !== 'skipped') {
        checked += 1
      }
      if (status === 'smaller') {
        changed += 1
      }
    } catch (error) {
      failed = true
      console.error(file, error instanceof Error ? error.message : error)
    }
  }
  if (selected.some(file => headerAssets.has(file))) {
    if (values.write) {
      await refreshHeaderGleam()
    } else {
      await checkHeaderGleam()
    }
    console.log('Verified header artwork and embedded sprites.')
  }
  console.log(
    `Checked ${checked} image files. ${changed} ${values.write ? 'optimized' : 'can be smaller'}.`,
  )
  if (changed && !values.write) {
    console.log('Run pnpm run assets:optimize to apply the changes.')
  }
  return failed || (changed > 0 && !values.write) ? 1 : 0
}

if (isMainModule(import.meta.url)) {
  runMain(() => runAssetCheck(process.argv.slice(2)), {
    describe: 'Check PNG and SVG assets across the checkout.',
    help: 'Usage: pnpm run check:assets [files or directories] [--lossless]\nUse pnpm run assets:optimize to write verified improvements.',
  })
}

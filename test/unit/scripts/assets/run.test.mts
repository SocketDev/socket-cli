import { execFileSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, it } from 'vitest'

import {
  checkImageFile,
  listImageAssets,
} from '../../../../scripts/assets/run.mts'
import { checkHelpRows } from '../../../../scripts/lib/help-rows.mts'
import {
  helpCornerKey,
  helpPalette,
  helpRowStyles,
} from '../../../../src/utils/terminal/help/palette.mts'
import rowCorners from '../../../../src/utils/terminal/help/row-corners.generated.json' with {
  type: 'json',
}

it('lists all bad Help tiles and tells the author how to fix them', () => {
  const tiles: Record<string, unknown> = { ...rowCorners, extra: '' }
  const styles = helpRowStyles(helpPalette.dark)
  delete tiles[helpCornerKey(...styles.deprecated)]
  tiles[helpCornerKey(...styles.open)] = 'AA=='
  tiles[helpCornerKey(...styles.hover)] =
    tiles[helpCornerKey(...styles.selected)]
  expect(() => checkHelpRows(tiles)).toThrow(
    /Invalid 6×6 RGBA tile for dark open.*Wrong colors for dark hover.*Missing tile for dark deprecated.*Missing tile for light deprecated.*Unused tile extra.*Run node scripts\/refresh\/header\/command-rows\.mts/s,
  )
})

it('finds nested and new images and writes only in fix mode', async () => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), 'cli-assets-')),
  )
  try {
    execFileSync('git', ['init', '-q', root])
    await mkdir(path.join(root, 'nested'))
    await writeFile(path.join(root, '.gitignore'), 'ignored.svg\n')
    await writeFile(path.join(root, 'ignored.svg'), '')
    const file = 'nested/a logo.SVG'
    const target = path.join(root, file)
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="2" height="2" fill="#ffffff"/></svg>'
    await writeFile(target, source)
    await writeFile(path.join(root, 'first.PNG'), '')
    execFileSync('git', ['add', 'first.PNG'], { cwd: root })
    expect(listImageAssets(root)).toEqual(['first.PNG', file])
    expect(await checkImageFile(root, file, false, false)).toBe('smaller')
    expect(await readFile(target, 'utf8')).toBe(source)
    expect(await checkImageFile(root, file, false, true)).toBe('smaller')
    expect(await checkImageFile(root, file, false, false)).toBe('unchanged')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

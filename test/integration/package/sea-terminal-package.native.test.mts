import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, it } from 'vitest'

import { readNativeTestEnvironment } from '../../../scripts/test/native/harness.mts'
import { nativeTarget } from '../../../src/sea/paths/native-tools.mts'

it('ships only the target OpenTUI library in the v2 RC SEA', async () => {
  const { appVersion, binary, stage } = readNativeTestEnvironment()
  expect(appVersion).toMatch(/^2\.\d+\.\d+-rc\.\d+$/u)
  const manifest = JSON.parse(
    await readFile(
      path.join(stage, `${path.parse(binary).name}.manifest.json`),
      'utf8',
    ),
  ) as {
    thirdPartyNotices: {
      externalDependencies: unknown[]
      rootDistribution: {
        documents: Array<{ path: string }>
        inventories: Array<{ path: string }>
      }
    }
  }
  const { documents, inventories } = manifest.thirdPartyNotices.rootDistribution
  expect(inventories.map(entry => entry.path)).toEqual(
    expect.arrayContaining([
      'dist/opentui/THIRD-PARTY-NOTICES-opentui.json',
      'dist/opentui/THIRD-PARTY-NOTICES-opentui-platform.json',
    ]),
  )
  const targets = new Set(
    documents.flatMap(({ path: document }) => {
      const match = document.match(
        /\/_opentui_core-((?:darwin|linux|win32)-(?:arm64|x64)(?:-musl)?)-\d/u,
      )
      return match ? [match[1]] : []
    }),
  )
  expect([...targets]).toEqual([nativeTarget(process.platform, process.arch)])
  expect(JSON.stringify(manifest.thirdPartyNotices)).not.toMatch(/blessed/iu)
})

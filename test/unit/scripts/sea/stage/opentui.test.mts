import { describe, expect, it } from 'vitest'

import { selectOpenTuiLibrary } from '../../../../../scripts/sea/stage/opentui.mts'

const target = { platform: 'linux', arch: 'arm64' }
const filename = 'libopentui.so'
const asset = (key: string) => ({ key, source: key })
const library = asset(`@opentui/core-linux-arm64/${filename}`)
const worker = asset('@opentui/core/parser.worker.js')

describe('OpenTUI SEA assets', () => {
  it('selects only the target library for the native controls', () => {
    expect(selectOpenTuiLibrary([worker, library], target, filename)).toBe(
      library,
    )
  })

  it('selects the musl library on Alpine', () => {
    const musl = asset(`@opentui/core-linux-x64-musl/${filename}`)
    expect(
      selectOpenTuiLibrary(
        [worker, musl],
        { platform: 'linux', arch: 'x64', libc: 'musl' },
        filename,
      ),
    ).toBe(musl)
  })

  it.each(['linux-x64', 'linux-arm64-musl', 'win32-arm64'])(
    'rejects an additional library from %s',
    platform => {
      const foreign = asset(
        `@opentui/core-${platform}/${platform.startsWith('win32') ? 'opentui.dll' : filename}`,
      )
      expect(() =>
        selectOpenTuiLibrary([library, foreign], target, filename),
      ).toThrow(foreign.key)
    },
  )

  it('requires the target library even when portable assets are present', () => {
    expect(() => selectOpenTuiLibrary([worker], target, filename)).toThrow(
      library.key,
    )
  })
})

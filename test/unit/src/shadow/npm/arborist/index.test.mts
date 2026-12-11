import { describe, expect, it } from 'vitest'

import {
  SafeArborist,
  installSafeArborist,
} from '../../../../../../src/shadow/npm/arborist/index.mts'
import { getNpmRequire } from '../../../../../../src/utils/npm-paths.mts'

describe('npm Arborist compatibility', () => {
  it('uses the Arborist and tree classes shipped with the selected npm', () => {
    const npmRequire = getNpmRequire()

    expect(Object.getPrototypeOf(SafeArborist)).toBe(
      npmRequire('@npmcli/arborist/lib/arborist/index.js'),
    )
  })

  it('installs SafeArborist for subsequent loads through the selected npm', () => {
    const npmRequire = getNpmRequire()
    const id = npmRequire.resolve('@npmcli/arborist/lib/arborist/index.js')
    const previous = npmRequire.cache[id]
    try {
      installSafeArborist()
      expect(npmRequire(id)).toBe(SafeArborist)
    } finally {
      if (previous) {
        npmRequire.cache[id] = previous
      } else {
        delete npmRequire.cache[id]
      }
    }
  })
})

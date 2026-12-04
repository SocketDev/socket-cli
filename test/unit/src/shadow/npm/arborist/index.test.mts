import { describe, expect, it } from 'vitest'

import { SafeArborist } from '../../../../../../src/shadow/npm/arborist/index.mts'
import { getNpmRequire } from '../../../../../../src/utils/npm-paths.mts'

describe('npm Arborist compatibility', () => {
  it('uses the Arborist and tree classes shipped with the selected npm', () => {
    const npmRequire = getNpmRequire()

    expect(Object.getPrototypeOf(SafeArborist)).toBe(
      npmRequire('@npmcli/arborist/lib/arborist/index.js'),
    )
  })
})

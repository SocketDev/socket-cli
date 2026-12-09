import { describe, expect, it } from 'vitest'

import { pinInstallerVersion } from '../../../../scripts/release/installer-version.mts'

describe('pinInstallerVersion', () => {
  const pin = '  default_version=2.1.1-rc.1'
  const next = '2.1.1-rc.2'

  it('updates the assignment and preserves the surrounding shell script', () => {
    expect(pinInstallerVersion(`#!/bin/sh\n${pin}\necho ok\n`, next)).toBe(
      `#!/bin/sh\n  default_version=${next}\necho ok\n`,
    )
  })

  it.each(['', `${pin}\n${pin}`, `${pin} # unexpected suffix`])(
    'requires exactly one complete assignment line',
    source => {
      expect(() => pinInstallerVersion(source, next)).toThrow('Expected one')
    },
  )
})

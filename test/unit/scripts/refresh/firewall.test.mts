import { expect, it } from 'vitest'

import { firewallPins } from '../../../../scripts/refresh/firewall.mts'
import pins from '../../../../scripts/sea/stage/sfw-pins.json' with {
  type: 'json',
}

function release(url: unknown, missing = false) {
  const free = String(url).includes('/sfw-free/')
  const assets = Object.entries(pins.assets)
    .filter(([name]) => name.startsWith('sfw-free-') === free)
    .map(([name, hash]) => ({
      name,
      digest: missing ? null : 'sha256:' + hash,
    }))
  return Promise.resolve(
    Response.json({
      tag_name: 'v' + pins.version,
      draft: false,
      prerelease: false,
      assets,
    }),
  )
}
it('collects both editions only when all targets have hashes', async () => {
  await expect(
    firewallPins(pins.version, url => release(url)),
  ).resolves.toEqual(pins)
  await expect(
    firewallPins(pins.version, url => release(url, true)),
  ).rejects.toThrow('Missing SHA-256')
  await expect(firewallPins('latest')).rejects.toThrow('release version')
})

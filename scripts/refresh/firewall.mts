import { writeFile } from 'node:fs/promises'

import { firewallRepos } from '../../src/paths/firewall.mts'
import pins from '../../src/sea/stage/sfw-pins.json' with { type: 'json' }
import { isMainModule } from '../lib/is-main-module.mts'

type Release = {
  tag_name: string
  draft: boolean
  prerelease: boolean
  assets: Array<{ name: string; digest: string | null }>
}

export async function firewallPins(version: string, request = fetch) {
  if (!/^\d+\.\d+\.\d+$/u.test(version)) {
    throw new Error('Pass a release version like 1.16.1.')
  }
  const assets = new Map<string, string>()
  await Promise.all(
    Object.entries(firewallRepos).map(async ([id, repo]) => {
      const url = `https://api.github.com/repos/SocketDev/${repo}/releases/tags/v${version}`
      const response = await request(url, {
        signal: AbortSignal.timeout(30000),
      })
      if (!response.ok) {
        throw new Error(`${url} returned ${response.status}`)
      }
      const release = (await response.json()) as Release
      if (
        release.tag_name !== 'v' + version ||
        release.draft ||
        release.prerelease
      ) {
        throw new Error(`Expected a stable ${id} release for ${version}`)
      }
      for (const asset of release.assets) {
        const edition = asset.name.startsWith('sfw-free-') ? 'sfw-free' : 'sfw'
        if (
          edition === id &&
          asset.digest &&
          /^sha256:[a-f0-9]{64}$/u.test(asset.digest)
        ) {
          assets.set(asset.name, asset.digest.slice(7))
        }
      }
    }),
  )
  const next = { ...pins.assets }
  for (const name of Object.keys(next) as Array<keyof typeof next>) {
    const digest = assets.get(name)
    if (!digest) {
      throw new Error(`Missing SHA-256 for ${name}`)
    }
    next[name] = digest
  }
  return { version, assets: next }
}
if (isMainModule(import.meta.url)) {
  const data = await firewallPins(process.argv[2] ?? '')
  await writeFile(
    new URL('../../src/sea/stage/sfw-pins.json', import.meta.url),
    JSON.stringify(data, null, 2) + '\n',
  )
}

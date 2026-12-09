import { readFileSync } from 'node:fs'

import { SEA_VERSION } from '../../src/sea/version.mts'
import { isMainModule } from '../lib/is-main-module.mts'

export const INSTALLER_PATH = 'scripts/install.sh'

export function pinInstallerVersion(source: string, version: string): string {
  // Match a whole assignment line inside the script (m), and count every
  // match (g) so duplicate pins fail before we rewrite the installer.
  const pin = /^ {2}default_version=\d+\.\d+\.\d+-rc\.\d+$/gm
  if (source.match(pin)?.length !== 1) {
    throw new Error('Expected one native RC version pin in scripts/install.sh.')
  }
  return source.replace(pin, `  default_version=${version}`)
}

if (isMainModule(import.meta.url)) {
  const source = readFileSync(INSTALLER_PATH, 'utf8')
  if (source !== pinInstallerVersion(source, SEA_VERSION)) {
    throw new Error(`Set the installer default_version to ${SEA_VERSION}.`)
  }
}

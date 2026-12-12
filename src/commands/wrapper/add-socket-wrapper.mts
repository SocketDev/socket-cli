import { appendFileSync, existsSync, readFileSync } from 'node:fs'

import { isSeaBuild } from '../../build-target.mts'
import { logger } from '../../utils/logger.mts'

export function addSocketWrapper(file: string): void {
  const profile = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const separator = profile && !profile.endsWith('\n') ? '\n' : ''
  appendFileSync(
    file,
    separator + 'alias npm="socket npm"\nalias npx="socket npx"\n',
  )

  const wrapper = isSeaBuild() ? 'Socket Firewall' : 'Socket safe npm'
  logger.success(`Added npm and npx aliases to ${file}. They use ${wrapper}.`)
  logger.log('Open a new terminal or reload your shell profile to use them.')
  logger.log('To turn them off, run `socket wrapper off`.')
}

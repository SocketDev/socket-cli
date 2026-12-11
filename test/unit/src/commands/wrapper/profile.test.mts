import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import { setFirewallAliases } from '../../../../../src/commands/wrapper/profile.mts'

it.each([
  ['', ''],
  ['# Settings', '# Settings\n'],
  ['# Settings\n', '# Settings\n'],
  ['# Settings\n\n', '# Settings\n\n'],
])(
  'keeps shell profile lines intact when toggling the aliases (%j)',
  async (original, prefix) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-wrapper-'))
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
    const profile = path.join(dir, '.bashrc')
    await fs.writeFile(profile, original)
    setFirewallAliases(profile, true)
    expect(await fs.readFile(profile, 'utf8')).toBe(
      prefix +
        'alias npm="sfw npm" # socket sfw\nalias npx="sfw npx" # socket sfw\n',
    )
    setFirewallAliases(profile, false)
    expect(await fs.readFile(profile, 'utf8')).toBe(prefix)
  },
)

it('reports a missing profile without creating it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-wrapper-'))
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))

  const profile = path.join(dir, 'missing', '.bashrc')
  expect(() => setFirewallAliases(profile, true)).toThrow(
    expect.objectContaining({ code: 'ENOENT' }),
  )
})

it('switches to native wrappers and passes all flags to npm and npx', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-wrapper-'))
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, '.zshrc')
  await fs.writeFile(file, '# mine\n')
  setFirewallAliases(file, true)
  setFirewallAliases(file, true, 'socket')
  expect(await fs.readFile(file, 'utf8')).toBe(
    '# mine\nalias npm="socket npm --" # socket sfw\nalias npx="socket npx --" # socket sfw\n',
  )
  setFirewallAliases(file, false)
  expect(await fs.readFile(file, 'utf8')).toBe('# mine\n')
})

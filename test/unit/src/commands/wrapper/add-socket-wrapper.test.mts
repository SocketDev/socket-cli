import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import { addSocketWrapper } from '../../../../../src/commands/wrapper/add-socket-wrapper.mts'
import { removeSocketWrapper } from '../../../../../src/commands/wrapper/remove-socket-wrapper.mts'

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
    addSocketWrapper(profile)
    expect(await fs.readFile(profile, 'utf8')).toBe(
      prefix + 'alias npm="socket npm"\nalias npx="socket npx"\n',
    )
    removeSocketWrapper(profile)
    expect(await fs.readFile(profile, 'utf8')).toBe(prefix)
  },
)

it('reports a write error when it cannot save the aliases', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-wrapper-'))
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))

  const profile = path.join(dir, 'missing', '.bashrc')
  expect(() => addSocketWrapper(profile)).toThrow(
    expect.objectContaining({ code: 'ENOENT' }),
  )
})

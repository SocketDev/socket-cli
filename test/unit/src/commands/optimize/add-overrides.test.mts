import { expect, it, vi } from 'vitest'

import { addOverrides } from '../../../../../src/commands/optimize/add-overrides.mts'

vi.mock('../../../../../src/commands/optimize/ls-by-agent.mts', () => ({
  listPackages: () => Promise.resolve('["gopd"]'),
}))
vi.mock('../../../../../src/utils/glob.mts', () => ({
  globWorkspace: () => Promise.resolve([]),
}))

it('keeps npm direct dev specs compatible with overrides when they also ship in production', async () => {
  const content = {
    devDependencies: { abab: '2.0.6', gopd: '1.0.1' },
    overrides: { abab: '2.0.6' },
    private: true,
  }
  const editor = {
    content,
    update: (changes: object) => Object.assign(content, changes),
    save: vi.fn(),
  }
  const cwd = process.cwd()
  await addOverrides(
    {
      agent: 'npm',
      agentVersion: { major: 11 },
      editablePkgJson: editor,
      pkgPath: cwd,
    } as never,
    cwd,
    { prod: true },
  )
  expect(content.devDependencies).toEqual({
    abab: '2.0.6',
    gopd: 'npm:@socketregistry/gopd@^1',
  })
  expect(content.overrides).toEqual({ abab: '2.0.6', gopd: '$gopd' })
})

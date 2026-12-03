import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const { buildUncoveredRoot, findDotnetEntries } = vi.hoisted(() => ({
  findDotnetEntries: vi.fn<(...args: never[]) => string[]>(),
  buildUncoveredRoot: vi.fn(),
}))

vi.mock(
  '../../../../../src/commands/manifest/detect-manifest-actions.mts',
  () => ({ findDotnetEntries }),
)
vi.mock(
  '../../../../../src/commands/manifest/discover-manifest-roots.mts',
  () => ({
    emptyMembership: () => new Set(),
  }),
)
vi.mock(
  '../../../../../src/commands/manifest/generate-recursive-manifests.mts',
  () => ({
    buildUncoveredRoot,
  }),
)

import { convertDotnetToFacts } from '../../../../../src/commands/manifest/convert-dotnet-to-facts.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  findDotnetEntries.mockReset()
  buildUncoveredRoot.mockReset()
  process.exitCode = undefined
  await Promise.all(
    directories
      .splice(0)
      .map(directory => fs.rm(directory, { recursive: true, force: true })),
  )
})

async function makeProjectDirectory(): Promise<string> {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-dotnet-facts-'),
  )
  directories.push(directory)
  return directory
}

describe('Dotnet recursive facts conversion', () => {
  it('reports when a project scan finds no solution or project files', async () => {
    const cwd = await makeProjectDirectory()
    findDotnetEntries.mockReturnValue([])
    const fail = vi.spyOn(logger, 'fail').mockImplementation(() => logger)

    await expect(convertDotnetToFacts({ config: {}, cwd })).resolves.toBeNull()

    expect(process.exitCode).toBe(1)
    expect(fail).toHaveBeenCalledWith(expect.stringContaining(cwd))
    expect(buildUncoveredRoot).not.toHaveBeenCalled()
  })

  it('uses an explicit entry file without scanning the project directory', async () => {
    const cwd = await makeProjectDirectory()
    const result = {
      factsPath: '/facts.json',
      projects: [],
      targetPath: '/target',
    }
    buildUncoveredRoot.mockResolvedValue(result)

    await expect(
      convertDotnetToFacts({
        config: { verbose: false },
        cwd,
        entryFile: 'src/App.csproj',
      }),
    ).resolves.toBe(result)

    expect(findDotnetEntries).not.toHaveBeenCalled()
    expect(buildUncoveredRoot).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd,
        ecosystem: 'dotnet',
        root: { dir: await fs.realpath(cwd), entryFile: 'src/App.csproj' },
      }),
    )
  })

  it('skips roots already covered by earlier projects and returns the last build', async () => {
    const cwd = await makeProjectDirectory()
    const result = {
      factsPath: '/facts.json',
      projects: [],
      targetPath: '/target',
    }
    findDotnetEntries.mockReturnValue(['App.sln', 'App.csproj', 'Tests.csproj'])
    buildUncoveredRoot
      .mockResolvedValueOnce('covered')
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce(undefined)
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger)

    await expect(
      convertDotnetToFacts({ config: { verbose: true }, cwd }),
    ).resolves.toBe(result)

    expect(buildUncoveredRoot).toHaveBeenCalledTimes(3)
    expect(info).toHaveBeenCalledWith(
      'Skipping `App.sln`: earlier builds cover its projects.',
    )
    const [firstOptions, secondOptions, thirdOptions] =
      buildUncoveredRoot.mock.calls.map(call => call[0])
    expect(firstOptions.covered).toBe(secondOptions.covered)
    expect(secondOptions.covered).toBe(thirdOptions.covered)
  })

  it('stops processing later projects after a build fails', async () => {
    const cwd = await makeProjectDirectory()
    findDotnetEntries.mockReturnValue(['App.sln', 'Tests.csproj'])
    buildUncoveredRoot.mockResolvedValueOnce(null)

    await expect(convertDotnetToFacts({ config: {}, cwd })).resolves.toBeNull()

    expect(buildUncoveredRoot).toHaveBeenCalledTimes(1)
  })

  it('returns no result when every discovered project is already covered', async () => {
    const cwd = await makeProjectDirectory()
    findDotnetEntries.mockReturnValue(['App.sln', 'App.csproj'])
    buildUncoveredRoot.mockResolvedValue('covered')

    await expect(
      convertDotnetToFacts({ config: { verbose: false }, cwd }),
    ).resolves.toBeUndefined()

    expect(buildUncoveredRoot).toHaveBeenCalledTimes(2)
  })
})

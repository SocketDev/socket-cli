import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { publishArtifactPair } from '../../../../../scripts/sea/build/publish.mts'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(directory => fs.rm(directory, { recursive: true, force: true })),
  )
})

async function createPublicationFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sea-publish-'))
  directories.push(root)
  const stagedBinary = path.join(root, 'staged', 'socket')
  const stagedManifest = path.join(root, 'staged', 'socket.json')
  const outputBinary = path.join(root, 'out', 'socket')
  const outputManifest = path.join(root, 'out', 'socket.json')
  const transactionDirectory = path.join(root, 'transaction')
  await fs.mkdir(path.dirname(stagedBinary), { recursive: true })
  await fs.mkdir(path.dirname(outputBinary), { recursive: true })
  await fs.writeFile(stagedBinary, 'new executable')
  await fs.chmod(stagedBinary, 0o755)
  await fs.writeFile(stagedManifest, 'new manifest')
  return {
    root,
    stagedBinary,
    stagedManifest,
    outputBinary,
    outputManifest,
    transactionDirectory,
  }
}

describe('SEA artifact pair publication', () => {
  it('replaces an existing artifact pair and preserves Unix executable mode', async () => {
    const fixture = await createPublicationFixture()
    await fs.writeFile(fixture.outputBinary, 'old executable')
    await fs.writeFile(fixture.outputManifest, 'old manifest')

    await publishArtifactPair(fixture)

    await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
      'new executable',
    )
    await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
      'new manifest',
    )
    if (process.platform !== 'win32') {
      expect((await fs.stat(fixture.outputBinary)).mode & 0o777).toBe(0o755)
    }
    await expect(fs.stat(fixture.transactionDirectory)).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('publishes the first artifact pair when neither output exists', async () => {
    const fixture = await createPublicationFixture()

    await publishArtifactPair(fixture)

    await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
      'new executable',
    )
    await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
      'new manifest',
    )
  })

  it('restores both old artifacts when installing the manifest fails', async () => {
    const fixture = await createPublicationFixture()
    await fs.writeFile(fixture.outputBinary, 'old executable')
    await fs.writeFile(fixture.outputManifest, 'old manifest')
    let failedInstall = false

    await expect(
      publishArtifactPair({
        ...fixture,
        operations: {
          rename: async (from, to) => {
            if (
              from === path.join(fixture.transactionDirectory, 'socket.json') &&
              to === fixture.outputManifest &&
              !failedInstall
            ) {
              failedInstall = true
              throw new Error('manifest install failed')
            }
            await fs.rename(from, to)
          },
        },
      }),
    ).rejects.toThrow('manifest install failed')

    await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
      'old executable',
    )
    await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
      'old manifest',
    )
    await expect(fs.stat(fixture.transactionDirectory)).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('restores an old binary when backing up the manifest fails', async () => {
    const fixture = await createPublicationFixture()
    await fs.writeFile(fixture.outputBinary, 'old executable')
    await fs.writeFile(fixture.outputManifest, 'old manifest')

    await expect(
      publishArtifactPair({
        ...fixture,
        operations: {
          rename: async (from, to) => {
            if (
              from === fixture.outputManifest &&
              to ===
                path.join(fixture.transactionDirectory, 'socket.json.previous')
            ) {
              throw new Error('manifest backup failed')
            }
            await fs.rename(from, to)
          },
        },
      }),
    ).rejects.toThrow('manifest backup failed')

    await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
      'old executable',
    )
    await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
      'old manifest',
    )
  })

  it('leaves published artifacts usable when a backup cannot be removed', async () => {
    const fixture = await createPublicationFixture()
    await fs.writeFile(fixture.outputBinary, 'old executable')
    await fs.writeFile(fixture.outputManifest, 'old manifest')
    const backup = path.join(
      fixture.transactionDirectory,
      'socket.json.previous',
    )

    await publishArtifactPair({
      ...fixture,
      operations: {
        rm: async (filename, options) => {
          if (filename === backup) {
            throw new Error('manifest backup is busy')
          }
          await fs.rm(filename, options)
        },
      },
    })

    await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
      'new executable',
    )
    await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
      'new manifest',
    )
    await expect(fs.readFile(backup, 'utf8')).resolves.toBe('old manifest')
    await expect(
      fs.stat(path.join(fixture.transactionDirectory, 'socket.previous')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('retains recoverable backups and reports incomplete rollback', async () => {
    const fixture = await createPublicationFixture()
    await fs.writeFile(fixture.outputBinary, 'old executable')
    await fs.writeFile(fixture.outputManifest, 'old manifest')
    const failed = new Set<string>()

    await expect(
      publishArtifactPair({
        ...fixture,
        operations: {
          rename: async (from, to) => {
            if (
              from === path.join(fixture.transactionDirectory, 'socket.json') &&
              to === fixture.outputManifest &&
              !failed.has('install')
            ) {
              failed.add('install')
              throw new Error('manifest install failed')
            }
            if (
              from ===
                path.join(fixture.transactionDirectory, 'socket.previous') &&
              to === fixture.outputBinary
            ) {
              throw new Error('binary rollback failed')
            }
            await fs.rename(from, to)
          },
        },
      }),
    ).rejects.toMatchObject({
      name: 'AggregateError',
      message: expect.stringContaining('rollback was incomplete'),
    })

    await expect(
      fs.readFile(
        path.join(fixture.transactionDirectory, 'socket.previous'),
        'utf8',
      ),
    ).resolves.toBe('old executable')
    await expect(fs.stat(fixture.transactionDirectory)).resolves.toBeDefined()
  })

  it('preserves the installation failure and cleanup error when rolling back a first publication', async () => {
    const fixture = await createPublicationFixture()
    const installError = new Error('cannot install manifest')
    const cleanupError = new Error('cannot remove binary')
    await expect(
      publishArtifactPair({
        ...fixture,
        operations: {
          rename: async (from, to) => {
            if (to === fixture.outputManifest) {
              throw installError
            }
            await fs.rename(from, to)
          },
          rm: async (target, options) => {
            if (target === fixture.outputBinary) {
              throw cleanupError
            }
            await fs.rm(target, options)
          },
        },
      }),
    ).rejects.toMatchObject({ errors: [installError, cleanupError] })
    await expect(fs.stat(fixture.outputManifest)).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await fs.readFile(fixture.outputBinary, 'utf8')).toBe(
      'new executable',
    )
  })

  it('retains previous files when backup cleanup fails after commit', async () => {
    const fixture = await createPublicationFixture()
    await fs.writeFile(fixture.outputBinary, 'old executable')
    await fs.writeFile(fixture.outputManifest, 'old manifest')
    const failedCleanup = new Set<string>()

    await publishArtifactPair({
      ...fixture,
      operations: {
        rm: async (target, options) => {
          if (
            (target ===
              path.join(fixture.transactionDirectory, 'socket.previous') ||
              target ===
                path.join(
                  fixture.transactionDirectory,
                  'socket.json.previous',
                )) &&
            !failedCleanup.has(target)
          ) {
            failedCleanup.add(target)
            throw new Error('backup cleanup failed')
          }
          await fs.rm(target, options)
        },
      },
    })

    await expect(
      fs.readFile(
        path.join(fixture.transactionDirectory, 'socket.previous'),
        'utf8',
      ),
    ).resolves.toBe('old executable')
    await expect(
      fs.readFile(
        path.join(fixture.transactionDirectory, 'socket.json.previous'),
        'utf8',
      ),
    ).resolves.toBe('old manifest')
  })
})

it('keeps the committed files when the executable backup remains busy', async () => {
  const fixture = await createPublicationFixture()
  await fs.writeFile(fixture.outputBinary, 'old executable')
  await fs.writeFile(fixture.outputManifest, 'old manifest')
  const backup = path.join(fixture.transactionDirectory, 'socket.previous')
  await publishArtifactPair({
    ...fixture,
    operations: {
      rm: async (filename, options) => {
        if (filename === backup) {
          throw new Error('executable backup is busy')
        }
        await fs.rm(filename, options)
      },
    },
  })
  await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
    'new executable',
  )
  await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
    'new manifest',
  )
  await expect(fs.readFile(backup, 'utf8')).resolves.toBe('old executable')
  await expect(
    fs.stat(path.join(fixture.transactionDirectory, 'socket.json.previous')),
  ).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects output paths whose parent is a regular file before publishing either artifact', async () => {
  const fixture = await createPublicationFixture()
  await fs.writeFile(fixture.outputBinary, 'old executable')
  await fs.writeFile(fixture.outputManifest, 'old manifest')

  await expect(
    publishArtifactPair({
      ...fixture,
      outputManifest: path.join(fixture.outputManifest, 'invalid-child.json'),
    }),
  ).rejects.toThrow()

  await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
    'old executable',
  )
  await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
    'old manifest',
  )
  await expect(fs.stat(fixture.transactionDirectory)).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('keeps the committed pair when removing an empty transaction directory fails', async () => {
  const fixture = await createPublicationFixture()

  await publishArtifactPair({
    ...fixture,
    operations: {
      rm: async (filename, options) => {
        if (filename === fixture.transactionDirectory) {
          throw new Error('directory busy')
        }
        await fs.rm(filename, options)
      },
    },
  })

  await expect(fs.readdir(fixture.transactionDirectory)).resolves.toEqual([])
  await expect(fs.readFile(fixture.outputBinary, 'utf8')).resolves.toBe(
    'new executable',
  )
  await expect(fs.readFile(fixture.outputManifest, 'utf8')).resolves.toBe(
    'new manifest',
  )
})

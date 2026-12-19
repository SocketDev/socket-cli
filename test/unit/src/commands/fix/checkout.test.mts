import { Buffer } from 'node:buffer'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, it, vi } from 'vitest'

import {
  createFixRemote,
  pushFixBranch,
  readFixRemoteBranch,
  resetFixCheckout,
  withFixCheckout,
} from '../../../../../src/commands/fix/checkout.mts'
import { withTmpDir } from '../../../../../src/utils/fs.mts'
import { gitCommit } from '../../../../../src/utils/git.mts'
import { spawn } from '../../../../../src/utils/spawn.mts'

it('fixes a nested project in a disposable checkout using committed inputs', async () => {
  await withTmpDir('socket-fix-test-', async root => {
    const cwd = path.join(root, 'project')
    const git = async (...args: string[]) =>
      (await spawn('git', args, { cwd: root })).stdout
    await mkdir(cwd)
    await git('init')
    await git('config', 'user.email', 'socket@example.test')
    await git('config', 'user.name', 'Socket Test')
    await git('config', 'commit.gpgsign', 'false')
    await writeFile(path.join(root, 'other.txt'), 'original')
    await writeFile(path.join(cwd, 'package.json'), '{}')
    await git('add', '.')
    await git('commit', '-m', 'Add project')
    const revision = await git('rev-parse', 'HEAD')
    await writeFile(path.join(root, 'other.txt'), 'staged')
    await git('add', 'other.txt')
    await writeFile(path.join(cwd, 'package.json'), '{"local":true}')
    await writeFile(path.join(cwd, 'local.json'), 'local only')

    await withFixCheckout(cwd, async checkout => {
      expect(checkout.revision).toBe(revision)
      expect(checkout.cwd).toBe(path.join(checkout.root, 'project'))
      expect(
        await readFile(path.join(checkout.cwd, 'package.json'), 'utf8'),
      ).toBe('{}')
      await expect(
        readFile(path.join(checkout.cwd, 'local.json')),
      ).rejects.toHaveProperty('code', 'ENOENT')
      await spawn('git', ['config', 'commit.gpgsign', 'false'], {
        cwd: checkout.root,
      })
      await writeFile(path.join(checkout.root, 'other.txt'), 'unrelated')
      await spawn('git', ['add', 'other.txt'], { cwd: checkout.root })
      await writeFile(path.join(checkout.cwd, 'package.json'), '{"fix":true}')
      expect(
        await gitCommit('Fix', ['package.json'], {
          cwd: checkout.cwd,
          email: 'socket@example.test',
          user: 'Socket Test',
        }),
      ).toBe(true)
      expect(
        (
          await spawn('git', ['show', '--name-only', '--format=', 'HEAD'], {
            cwd: checkout.root,
          })
        ).stdout,
      ).toBe('project/package.json')
      await resetFixCheckout(checkout)
      expect(
        await readFile(path.join(checkout.cwd, 'package.json'), 'utf8'),
      ).toBe('{}')
    })

    expect(await git('rev-parse', 'HEAD')).toBe(revision)
    expect(await git('show', ':other.txt')).toBe('staged')
    expect(await readFile(path.join(cwd, 'package.json'), 'utf8')).toBe(
      '{"local":true}',
    )
    expect(await readFile(path.join(cwd, 'local.json'), 'utf8')).toBe(
      'local only',
    )
  })
}, 15_000)

it('keeps initialized submodules at their recorded commits', async () => {
  await withTmpDir('socket-fix-submodules-', async dir => {
    const source = path.join(dir, 'source')
    const parent = path.join(dir, 'parent')
    const init = async (cwd: string) => {
      await mkdir(cwd)
      await spawn('git', ['init'], { cwd })
      await spawn('git', ['config', 'user.email', 'socket@example.test'], {
        cwd,
      })
      await spawn('git', ['config', 'user.name', 'Socket Test'], { cwd })
      await spawn('git', ['config', 'commit.gpgsign', 'false'], { cwd })
      await writeFile(path.join(cwd, 'input.txt'), 'committed')
      expect(
        await gitCommit('Initial files', ['input.txt'], {
          cwd,
          email: 'socket@example.test',
          user: 'Socket Test',
        }),
      ).toBe(true)
    }
    await init(source)
    await init(parent)
    const submodule = 'sub folder'
    await spawn(
      'git',
      [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        source,
        submodule,
      ],
      { cwd: parent },
    )
    expect(
      await gitCommit('Add submodule', ['.gitmodules', submodule], {
        cwd: parent,
        email: 'socket@example.test',
        user: 'Socket Test',
      }),
    ).toBe(true)
    const original = path.join(parent, submodule, 'input.txt')
    await writeFile(original, 'working copy')

    await withFixCheckout(parent, async checkout => {
      const isolated = path.join(checkout.root, submodule, 'input.txt')
      expect(await readFile(isolated, 'utf8')).toBe('committed')
      await writeFile(isolated, 'changed during fix')
      await resetFixCheckout(checkout)
      expect(await readFile(isolated, 'utf8')).toBe('committed')
    })
    expect(await readFile(original, 'utf8')).toBe('working copy')
  })
}, 15_000)

it.skipIf(process.platform === 'win32')(
  'preserves whitespace at the end of the source repository path',
  async () => {
    await withTmpDir('socket-fix-test-', async dir => {
      const source = path.join(dir, 'checkout ')
      await mkdir(source)
      await spawn('git', ['init'], { cwd: source })
      await writeFile(path.join(source, 'package.json'), '{}')
      expect(
        await gitCommit('Add project', ['package.json'], {
          cwd: source,
          email: 'socket@example.test',
          user: 'Socket Test',
        }),
      ).toBe(true)

      await withFixCheckout(source, async ({ cwd }) => {
        expect(await readFile(path.join(cwd, 'package.json'), 'utf8')).toBe(
          '{}',
        )
      })
    })
  },
)

it('passes GitHub authentication in the Git environment instead of the URL', () => {
  const token = 'fixture-token'
  const { env, url } = createFixRemote({ owner: 'owner', repo: 'repo' }, token)
  expect(new URL(url).pathname).toBe('/owner/repo.git')
  expect(url).not.toContain(token)
  expect(env['GIT_CONFIG_KEY_1']).toBe(`http.${url}.extraHeader`)
  expect(env['GIT_CONFIG_VALUE_1']).toBe(
    `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  )
  expect(env['GIT_CONFIG_VALUE_2']).toBe('false')
})

it('creates a branch and rejects a stale push lease against a local Git remote', async () => {
  await withTmpDir('socket-fix-lease-', async dir => {
    const source = path.join(dir, 'source')
    const bare = path.join(dir, 'remote.git')
    await mkdir(source)
    await spawn('git', ['init'], { cwd: source })
    await spawn('git', ['init', '--bare', bare], { cwd: dir })
    const remote = { url: bare, env: process.env }
    const branch = 'socket-fix'
    const commit = async (text: string) => {
      await writeFile(path.join(source, 'package.json'), text)
      expect(
        await gitCommit(text, ['package.json'], {
          cwd: source,
          email: 'socket@example.test',
          user: 'Socket Test',
        }),
      ).toBe(true)
      return (await spawn('git', ['rev-parse', 'HEAD'], { cwd: source })).stdout
    }
    const first = await commit('{}')
    expect(await readFixRemoteBranch(remote, branch, source)).toBeUndefined()
    await pushFixBranch(remote, branch, source)
    expect(await readFixRemoteBranch(remote, branch, source)).toBe(first)

    const second = await commit('{"private":true}')
    await expect(pushFixBranch(remote, branch, source)).rejects.toThrow(
      'Could not push the Socket Fix branch',
    )
    expect(await readFixRemoteBranch(remote, branch, source)).toBe(first)
    await pushFixBranch(remote, branch, source, first)
    expect(await readFixRemoteBranch(remote, branch, source)).toBe(second)
    await expect(
      readFixRemoteBranch(
        {
          ...remote,
          url: path.join(dir, 'missing.git'),
        },
        branch,
        source,
      ),
    ).rejects.toThrow('Could not check the Socket Fix branch')
  })
})

it('rejects unsafe repository names before preparing authentication', () => {
  for (const repo of ['..', '.', 'repo/path']) {
    expect(() =>
      createFixRemote({ owner: 'fixture', repo }, 'fixture-token'),
    ).toThrow('Could not identify the target GitHub repository')
  }
})

it('rejects Git path overrides before cloning the checkout', async () => {
  vi.stubEnv('GIT_INDEX_FILE', 'unrelated-index')
  try {
    await expect(
      withFixCheckout('.', async () => {
        throw new Error('Checkout callback should not run')
      }),
    ).rejects.toThrow('Remove the Git path overrides')
  } finally {
    vi.unstubAllEnvs()
  }
})

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { parseManifestDiscoveryFlags } from '../../../../src/commands/scan/manifest-discovery-flags.mts'
import constants, {
  PACKAGE_JSON,
  PACKAGE_LOCK_JSON,
  PNPM_LOCK_YAML,
  YARN_LOCK,
} from '../../../../src/constants.mjs'
import * as bin from '../../../../src/utils/bin.mts'
import {
  findBinPathDetailsSync,
  findNpmDirPathSync,
  getPackageFilesForScan,
} from '../../../../src/utils/path-resolve.mts'
import { normalizePath } from '../../../../src/utils/path.mts'

let mockFixturePath = ''

function mockTestFs(config: Record<string, unknown>): void {
  const writeEntry = (filename: string, value: unknown): void => {
    if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
      mkdirSync(filename, { recursive: true })
      for (const [name, child] of Object.entries(value)) {
        writeEntry(path.join(filename, name), child)
      }
      return
    }
    mkdirSync(path.dirname(filename), { recursive: true })
    writeFileSync(filename, value as string | Uint8Array)
  }
  for (const [filename, value] of Object.entries(config)) {
    writeEntry(filename, value)
  }
}

const globPatterns = {
  general: {
    readme: {
      pattern: '*readme*',
    },
    notice: {
      pattern: '*notice*',
    },
    license: {
      pattern: '{licen{s,c}e{,-*},copying}',
    },
  },
  npm: {
    packagejson: {
      pattern: PACKAGE_JSON,
    },
    packagelockjson: {
      pattern: PACKAGE_LOCK_JSON,
    },
    npmshrinkwrap: {
      pattern: 'npm-shrinkwrap.json',
    },
    yarnlock: {
      pattern: YARN_LOCK,
    },
    pnpmlock: {
      pattern: PNPM_LOCK_YAML,
    },
    pnpmworkspace: {
      pattern: 'pnpm-workspace.yaml',
    },
  },
  pypi: {
    pipfile: {
      pattern: 'pipfile',
    },
    pyproject: {
      pattern: 'pyproject.toml',
    },
    requirements: {
      pattern:
        '{*requirements.txt,requirements/*.txt,requirements-*.txt,requirements.frozen}',
    },
    setuppy: {
      pattern: 'setup.py',
    },
  },
}

type Fn = (...args: any[]) => Promise<any[]>

const sortedPromise =
  (fn: Fn) =>
  async (...args: any[]) => {
    const result = await fn(...args)
    return result.sort()
  }
const sortedGetPackageFilesFullScans = sortedPromise(getPackageFilesForScan)

describe('Path Resolve', () => {
  afterEach(() => {
    rmSync(mockFixturePath, { recursive: true, force: true })
  })

  beforeEach(() => {
    mockFixturePath = normalizePath(
      mkdtempSync(path.join(os.tmpdir(), 'path-resolve-test-')),
    )
  })

  describe('getPackageFilesForScan()', () => {
    it('should handle a "." inputPath', async () => {
      mockTestFs({
        [`${mockFixturePath}/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(['.'], globPatterns, {
        cwd: mockFixturePath,
      })
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/package.json`,
      ])
    })

    it.each([
      { targets: ['.'] },
      { targets: ['package.json', 'pyproject.toml'] },
    ])('excludes selected API families for $targets', async ({ targets }) => {
      mockTestFs({
        [`${mockFixturePath}/package.json`]: '{}',
        [`${mockFixturePath}/pyproject.toml`]: '',
      })
      const find = (excludedEcosystems: string[]) =>
        getPackageFilesForScan(targets, globPatterns, {
          cwd: mockFixturePath,
          excludedEcosystems,
        })
      expect(await find(['npm'])).toEqual([`${mockFixturePath}/pyproject.toml`])
      expect(await find(['npm', 'pypi'])).toEqual([])
      await expect(find(['typo'])).rejects.toThrow(
        'Unknown manifest ecosystem "typo"',
      )
    })

    it('follows a linked manifest unless scanning installed node modules', async () => {
      const manifest = path.join(mockFixturePath, 'package.json')
      const original = path.join(mockFixturePath, 'shared.json')
      writeFileSync(original, '{}')
      symlinkSync(original, manifest, 'file')
      const find = (dir: string) =>
        getPackageFilesForScan(['package.json'], globPatterns, {
          cwd: mockFixturePath,
          includeDirs: [dir],
        })

      expect((await find('coverage')).map(normalizePath)).toEqual([
        normalizePath(manifest),
      ])
      await expect(find('node_modules')).resolves.toEqual([])
    })

    it('reopens names below scan targets while keeping user exclusions', async () => {
      const target = 'app'
      mockTestFs({
        [`${mockFixturePath}/app/coverage/package.json`]: '{}',
        [`${mockFixturePath}/app/coverage/.gitignore`]: 'ignored/\n!keep/\n',
        [`${mockFixturePath}/app/coverage/ignored/package.json`]: '{}',
        [`${mockFixturePath}/app/coverage/skip/package.json`]: '{}',
        [`${mockFixturePath}/app/coverage/coverage/package.json`]: '{}',
        [`${mockFixturePath}/app/normal/package.json`]: '{}',
        [`${mockFixturePath}/other/coverage/package.json`]: '{}',
      })
      const actual = await sortedGetPackageFilesFullScans(
        [target, target],
        globPatterns,
        {
          cwd: mockFixturePath,
          includeDirs: ['coverage', 'missing'],
          additionalIgnores: ['app/coverage/skip/**'],
        },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/app/coverage/coverage/package.json`,
        `${mockFixturePath}/app/coverage/package.json`,
        `${mockFixturePath}/app/normal/package.json`,
      ])
    })

    it('adds module folders while respecting path and ecosystem exclusions', async () => {
      const cwd = mockFixturePath
      const files = [
        'bower_components/a/package.json',
        'bower_components/a/requirements.txt',
        'coverage/package.json',
        'jspm_packages/b/package.json',
        'node_modules/c/node_modules/d/package.json',
        'node_modules/skip/package.json',
        'package.json',
      ]
      mockTestFs(
        Object.fromEntries(files.map(file => [path.join(cwd, file), ''])),
      )
      const find = async (includeModuleFolders: boolean) => {
        const found = await getPackageFilesForScan(['.'], globPatterns, {
          ...parseManifestDiscoveryFlags({
            includeModuleFolders,
            excludedEcosystems: 'pypi',
          }),
          cwd,
          additionalIgnores: ['node_modules/skip/**'],
        })
        return found.map(file => normalizePath(path.relative(cwd, file))).sort()
      }
      // Socket CLI already scans jspm_packages by default.
      expect(await find(false)).toEqual([
        'jspm_packages/b/package.json',
        'package.json',
      ])
      expect(await find(true)).toEqual([
        'bower_components/a/package.json',
        'jspm_packages/b/package.json',
        'node_modules/c/node_modules/d/package.json',
        'package.json',
      ])
    })

    it('should handle a directory path input', async () => {
      const subDirPath = normalizePath(path.join(mockFixturePath, 'subdir'))
      mockTestFs({
        [`${mockFixturePath}/package.json`]: '{}',
        [`${subDirPath}/package.json`]: '{}',
        [`${subDirPath}/nested/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        [subDirPath],
        globPatterns,
        {
          cwd: mockFixturePath,
        },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${subDirPath}/nested/package.json`,
        `${subDirPath}/package.json`,
      ])
    })

    it('should normalize Windows-style relative directory paths', async () => {
      const kernelDirPath = normalizePath(path.join(mockFixturePath, 'Kernel'))
      mockTestFs({
        [`${kernelDirPath}/package.json`]: '{}',
        [`${kernelDirPath}/nested/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['.\\Kernel\\'],
        globPatterns,
        { cwd: mockFixturePath },
      )

      expect(actual.map(normalizePath)).toEqual([
        `${kernelDirPath}/nested/package.json`,
        `${kernelDirPath}/package.json`,
      ])
    })

    it('scans an absolute manifest outside the working directory', async () => {
      const cwd = path.join(mockFixturePath, 'workspace')
      const external = path.join(mockFixturePath, 'other', 'package.json')
      mockTestFs({
        [path.join(cwd, '.gitignore')]: '*.json\n!keep.json',
        [external]: '{}',
      })
      const files = await getPackageFilesForScan([external], globPatterns, {
        cwd,
      })
      expect(files.map(normalizePath)).toEqual([normalizePath(external)])
    })

    it.each([path.sep, path.sep.repeat(2)])(
      'scans an absolute directory outside cwd with trailing separators (%j)',
      async suffix => {
        const cwd = path.join(mockFixturePath, 'workspace')
        const external = path.join(mockFixturePath, 'other')
        const manifest = path.join(external, 'nested', 'package.json')
        mockTestFs({
          [path.join(cwd, 'package.json')]: '{}',
          [manifest]: '{}',
        })

        const files = await getPackageFilesForScan(
          [external + suffix],
          globPatterns,
          { cwd },
        )
        expect(files.map(normalizePath)).toEqual([normalizePath(manifest)])
      },
    )

    it('should keep scan-root ignores effective when the input path is absolute', async () => {
      const appDirPath = normalizePath(path.join(mockFixturePath, 'apps/api'))
      mockTestFs({
        [`${appDirPath}/package.json`]: '{}',
        [`${appDirPath}/src/package.json`]: '{}',
        [`${appDirPath}/tests/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        [appDirPath],
        globPatterns,
        {
          additionalIgnores: ['apps/api/tests', 'apps/api/tests/**'],
          cwd: mockFixturePath,
        },
      )

      expect(actual.map(normalizePath)).toEqual([
        `${appDirPath}/package.json`,
        `${appDirPath}/src/package.json`,
      ])
    })

    it('should respect ignores from socket config', async () => {
      mockTestFs({
        [`${mockFixturePath}/bar/package-lock.json`]: '{}',
        [`${mockFixturePath}/bar/package.json`]: '{}',
        [`${mockFixturePath}/foo/package-lock.json`]: '{}',
        [`${mockFixturePath}/foo/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        {
          cwd: mockFixturePath,
          config: {
            version: 2,
            projectIgnorePaths: ['bar/*', '!bar/package.json'],
            issueRules: {},
            githubApp: {},
          },
        },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/bar/package.json`,
        `${mockFixturePath}/foo/package-lock.json`,
        `${mockFixturePath}/foo/package.json`,
      ])
    })

    it('should respect .gitignore', async () => {
      mockTestFs({
        [`${mockFixturePath}/.gitignore`]: 'bar/*\n!bar/package.json',
        [`${mockFixturePath}/bar/package-lock.json`]: '{}',
        [`${mockFixturePath}/bar/package.json`]: '{}',
        [`${mockFixturePath}/foo/package-lock.json`]: '{}',
        [`${mockFixturePath}/foo/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/bar/package.json`,
        `${mockFixturePath}/foo/package-lock.json`,
        `${mockFixturePath}/foo/package.json`,
      ])
    })

    it('should always ignore some paths', async () => {
      mockTestFs({
        // Mirrors the list from
        // https://github.com/novemberborn/ignore-by-default/blob/v2.1.0/index.js
        [`${mockFixturePath}/.git/some/dir/package.json`]: '{}',
        [`${mockFixturePath}/.log/some/dir/package.json`]: '{}',
        [`${mockFixturePath}/.nyc_output/some/dir/package.json`]: '{}',
        [`${mockFixturePath}/.sass-cache/some/dir/package.json`]: '{}',
        [`${mockFixturePath}/.yarn/some/dir/package.json`]: '{}',
        [`${mockFixturePath}/bower_components/some/dir/package.json`]: '{}',
        [`${mockFixturePath}/coverage/some/dir/package.json`]: '{}',
        [`${mockFixturePath}/node_modules/socket/package.json`]: '{}',
        [`${mockFixturePath}/foo/package-lock.json`]: '{}',
        [`${mockFixturePath}/foo/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/foo/package-lock.json`,
        `${mockFixturePath}/foo/package.json`,
      ])
    })

    it('should ignore irrelevant matches', async () => {
      mockTestFs({
        [`${mockFixturePath}/foo/package-foo.json`]: '{}',
        [`${mockFixturePath}/foo/package-lock.json`]: '{}',
        [`${mockFixturePath}/foo/package.json`]: '{}',
        [`${mockFixturePath}/foo/random.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/foo/package-lock.json`,
        `${mockFixturePath}/foo/package.json`,
      ])
    })

    it('should be lenient on oddities', async () => {
      mockTestFs({
        [`${mockFixturePath}/package.json`]: {
          /* Empty directory */
        },
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([])
    })

    it('should resolve package and lockfile', async () => {
      mockTestFs({
        [`${mockFixturePath}/package-lock.json`]: '{}',
        [`${mockFixturePath}/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/package-lock.json`,
        `${mockFixturePath}/package.json`,
      ])
    })

    it('should resolve package without lockfile', async () => {
      mockTestFs({
        [`${mockFixturePath}/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/package.json`,
      ])
    })

    it('should support alternative lockfiles', async () => {
      mockTestFs({
        [`${mockFixturePath}/yarn.lock`]: '{}',
        [`${mockFixturePath}/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/package.json`,
        `${mockFixturePath}/yarn.lock`,
      ])
    })

    it('should handle all variations', async () => {
      mockTestFs({
        [`${mockFixturePath}/package-lock.json`]: '{}',
        [`${mockFixturePath}/package.json`]: '{}',
        [`${mockFixturePath}/foo/package-lock.json`]: '{}',
        [`${mockFixturePath}/foo/package.json`]: '{}',
        [`${mockFixturePath}/bar/yarn.lock`]: '{}',
        [`${mockFixturePath}/bar/package.json`]: '{}',
        [`${mockFixturePath}/abc/package.json`]: '{}',
      })

      const actual = await sortedGetPackageFilesFullScans(
        ['**/*'],
        globPatterns,
        { cwd: mockFixturePath },
      )
      expect(actual.map(normalizePath)).toEqual([
        `${mockFixturePath}/abc/package.json`,
        `${mockFixturePath}/bar/package.json`,
        `${mockFixturePath}/bar/yarn.lock`,
        `${mockFixturePath}/foo/package-lock.json`,
        `${mockFixturePath}/foo/package.json`,
        `${mockFixturePath}/package-lock.json`,
        `${mockFixturePath}/package.json`,
      ])
    })

    // The supported-file patterns from the SDK are lowercase (e.g. 'pipfile'),
    // but real Python projects often use capitalized filenames such as
    // `Pipfile` and `Pipfile.lock`. Pattern matching must be case-insensitive
    // so those files are not silently dropped from the scan.
    describe('case-insensitive manifest matching', () => {
      const pythonPatterns = {
        npm: {
          packagejson: { pattern: PACKAGE_JSON },
        },
        pypi: {
          pipfile: { pattern: 'pipfile' },
          pipfilelock: { pattern: 'pipfile.lock' },
          pyproject: { pattern: 'pyproject.toml' },
          requirements: {
            pattern:
              '{*requirements.txt,requirements/*.txt,requirements-*.txt,requirements.frozen}',
          },
          setuppy: { pattern: 'setup.py' },
          uvlock: { pattern: 'uv.lock' },
        },
      }

      const sortedGetPythonFiles = sortedPromise(getPackageFilesForScan)

      it('picks up canonical Pipfile and Pipfile.lock (uppercase P)', async () => {
        mockTestFs({
          [`${mockFixturePath}/project-pipfile/Pipfile`]: '',
          [`${mockFixturePath}/project-pipfilelock/Pipfile.lock`]: '{}',
        })

        const actual = await sortedGetPythonFiles(['**/*'], pythonPatterns, {
          cwd: mockFixturePath,
        })
        expect(actual.map(normalizePath)).toEqual([
          `${mockFixturePath}/project-pipfile/Pipfile`,
          `${mockFixturePath}/project-pipfilelock/Pipfile.lock`,
        ])
      })

      it('picks up every Python sibling project in a mixed-format root', async () => {
        mockTestFs({
          [`${mockFixturePath}/project-a/pyproject.toml`]: '',
          [`${mockFixturePath}/project-a/uv.lock`]: '',
          [`${mockFixturePath}/project-a/src/main.py`]: '',
          [`${mockFixturePath}/project-b/requirements.txt`]: '',
          [`${mockFixturePath}/project-b/src/main.py`]: '',
        })

        const actual = await sortedGetPythonFiles(['**/*'], pythonPatterns, {
          cwd: mockFixturePath,
        })
        expect(actual.map(normalizePath)).toEqual([
          `${mockFixturePath}/project-a/pyproject.toml`,
          `${mockFixturePath}/project-a/uv.lock`,
          `${mockFixturePath}/project-b/requirements.txt`,
        ])
      })
    })
  })

  describe('executable discovery', () => {
    it('resolves an installed executable from PATH', () => {
      const result = findBinPathDetailsSync('node')

      expect(result).toMatchObject({
        name: 'node',
        path: expect.any(String),
        shadowed: false,
      })
      expect(path.isAbsolute(result.path!)).toBe(true)
    })

    it('skips an executable in the Socket shadow directory', () => {
      const lookup = vi
        .spyOn(bin, 'whichBinSync')
        .mockReturnValueOnce([
          path.join(constants.shadowBinPath, 'node'),
          process.execPath,
        ])
      try {
        expect(findBinPathDetailsSync('node')).toEqual({
          name: 'node',
          path: bin.resolveBinPathSync(process.execPath),
          shadowed: true,
        })
      } finally {
        lookup.mockRestore()
      }
    })

    it('returns no path when the requested executable is absent from PATH', () => {
      expect(
        findBinPathDetailsSync('socket-cli-test-binary-that-does-not-exist'),
      ).toEqual({
        name: 'socket-cli-test-binary-that-does-not-exist',
        path: undefined,
        shadowed: false,
      })
    })

    it('returns no npm installation when an executable path has no npm modules', () => {
      expect(
        findNpmDirPathSync(path.join(mockFixturePath, 'bin', 'npm')),
      ).toBeUndefined()
    })

    it('finds an npm installation above its bin directory', () => {
      const npmDirectory = path.join(mockFixturePath, 'node_modules', 'npm')
      mkdirSync(path.join(npmDirectory, 'node_modules'), { recursive: true })

      expect(findNpmDirPathSync(path.join(npmDirectory, 'bin', 'npm'))).toBe(
        npmDirectory,
      )
    })

    it('finds npm in the lib directory of a mise-managed Node installation', () => {
      const nodeInstall = path.join(
        mockFixturePath,
        'mise',
        'installs',
        'node',
        'v24.0.0',
      )
      const npmDirectory = path.join(nodeInstall, 'lib', 'node_modules', 'npm')
      mkdirSync(path.join(npmDirectory, 'node_modules'), { recursive: true })

      expect(findNpmDirPathSync(path.join(nodeInstall, 'bin', 'npm'))).toBe(
        npmDirectory,
      )
    })
  })
})

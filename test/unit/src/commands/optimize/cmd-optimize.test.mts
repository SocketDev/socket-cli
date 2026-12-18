import { existsSync, promises } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import trash from 'trash'
import { afterEach, describe, expect } from 'vitest'
import { parseAllDocuments } from 'yaml'

import constants, {
  FLAG_CONFIG,
  FLAG_DRY_RUN,
  FLAG_HELP,
  FLAG_JSON,
  FLAG_MARKDOWN,
  FLAG_PIN,
  FLAG_PROD,
  FLAG_VERSION,
  NPM,
  PACKAGE_JSON,
  PACKAGE_LOCK_JSON,
  PNPM,
  PNPM_LOCK_YAML,
  PNPM_WORKSPACE_YAML,
} from '../../../../../src/constants.mts'
import {
  getManifestData,
  readPackageJson,
} from '../../../../../src/utils/packages.mts'
import { cmdit, spawnSocketCli, testPath } from '../../../../utils.mts'

import type { OptimizationChange } from '../../../../../src/commands/optimize/optimization-transaction.mts'

const fixtureBaseDir = path.join(testPath, 'fixtures/commands/optimize')
const npmFixtureDir = path.join(fixtureBaseDir, NPM)
const pnpmFixtureDir = path.join(fixtureBaseDir, PNPM)
const tempFixtures: string[] = []

async function createTempFixture(sourceDir: string): Promise<string> {
  const tempDir = await promises.mkdtemp(
    path.join(tmpdir(), 'socket-optimize-test-'),
  )
  tempFixtures.push(tempDir)

  // Copy package.json.
  const sourcePackageJson = path.join(sourceDir, PACKAGE_JSON)
  const destPackageJson = path.join(tempDir, PACKAGE_JSON)
  await promises.copyFile(sourcePackageJson, destPackageJson)

  // Copy lockfile if it exists.
  const sourceLockFile = path.join(sourceDir, PNPM_LOCK_YAML)
  if (existsSync(sourceLockFile)) {
    const destLockFile = path.join(tempDir, PNPM_LOCK_YAML)
    await promises.copyFile(sourceLockFile, destLockFile)
  }

  // Copy package-lock.json for npm fixtures.
  const sourcePackageLock = path.join(sourceDir, PACKAGE_LOCK_JSON)
  if (existsSync(sourcePackageLock)) {
    const destPackageLock = path.join(tempDir, PACKAGE_LOCK_JSON)
    await promises.copyFile(sourcePackageLock, destPackageLock)
  }

  return tempDir
}

describe('socket optimize', async () => {
  const { binCliPath } = constants

  afterEach(async () => {
    await Promise.all(
      tempFixtures
        .splice(0)
        .map(directory =>
          promises.rm(directory, { force: true, recursive: true }),
        ),
    )
  })

  cmdit(
    ['optimize', '--images', FLAG_JSON, FLAG_CONFIG, '{}'],
    'previews an image and saves the report without a package file',
    async cmd => {
      const dir = await promises.mkdtemp(path.join(tmpdir(), 'socket-image-'))
      tempFixtures.push(dir)
      const image = path.join(dir, 'my logo.svg')
      const csv = path.join(dir, 'my report.csv')
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">  <path fill="#ffffff" d="M0 0L8 8H0Z"/>  </svg>'
      await promises.writeFile(image, svg)
      const { code, stdout } = await spawnSocketCli(binCliPath, [
        ...cmd,
        image,
        '--csv',
        csv,
      ])
      expect(code).toBe(0)
      expect(JSON.parse(stdout)).toMatchObject({
        write: false,
        results: [{ status: 'preview' }],
        saved: csv,
      })
      expect(await promises.readFile(csv, 'utf8')).toContain('my logo.svg')
      expect(await promises.readFile(image, 'utf8')).toBe(svg)
    },
  )

  cmdit(
    ['optimize', '--images', '--write', FLAG_CONFIG, '{}'],
    'requires an explicit target before writing images',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd)
      expect(code).toBe(1)
      expect(stderr).toContain('Choose a file or folder to write')
    },
  )

  cmdit(
    ['optimize', FLAG_HELP, FLAG_CONFIG, '{}'],
    `should support ${FLAG_HELP}`,
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      expect(stdout).toMatchInlineSnapshot(
        `
        "Optimize dependencies or shrink PNG and SVG files

          Usage
            $ socket optimize [options] [CWD=.]
            $ socket optimize --images [path] [--write] [--csv report.csv]

          API Token Requirements (dependencies only)
            - Quota: 100 units
            - Permissions: packages:list

          Options
            --csv               Save the image report to a new .csv file
            --images            Preview PNG and SVG savings in a file or folder
            --json              Output as JSON
            --list-overrides    List pnpm override ownership and use
            --markdown          Output as Markdown
            --pin               Pin overrides to latest version
            --prod              Add overrides for production dependencies only
            --prune             Remove unused pnpm overrides added by Socket
            --write             Write smaller images after checking every pixel

          Examples
            $ socket optimize
            $ socket optimize ./path/to/project --pin
            $ socket optimize --images ./assets
            $ socket optimize --images logo.png --write --csv report.csv"
      `,
      )
      expect(`\n   ${stderr}`).toMatchInlineSnapshot(`
        "
           _____         _       _        /---------------
          |   __|___ ___| |_ ___| |_      | CLI: <redacted>
          |__   | * |  _| '_| -_|  _|     | token: <redacted>, org: <redacted>
          |_____|___|___|_,_|___|_|.dev   | Command: \`socket optimize\`, cwd: <redacted>"
      `)

      expect(code, 'explicit help should exit with code 0').toBe(0)
      expect(stderr, 'banner includes base command').toContain(
        '`socket optimize`',
      )
    },
  )

  cmdit(
    ['optimize', FLAG_DRY_RUN, FLAG_JSON, FLAG_CONFIG, '{}'],
    'previews lockfile dependencies without changing the project',
    async cmd => {
      const cwd = await createTempFixture(pnpmFixtureDir)
      const readInputs = () =>
        Promise.all(
          [PACKAGE_JSON, PNPM_LOCK_YAML].map(name =>
            promises.readFile(path.join(cwd, name), 'utf8'),
          ),
        )
      const original = await readInputs()
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd,
      })
      expect(code, stderr).toBe(0)
      expect(JSON.parse(stdout).data.changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: PNPM_WORKSPACE_YAML,
            selector: 'gopd',
          }),
        ]),
      )
      expect(await readInputs()).toEqual(original)
      expect(existsSync(path.join(cwd, PNPM_WORKSPACE_YAML))).toBe(false)
      expect(existsSync(path.join(cwd, '.socket-optimize.json'))).toBe(false)
      expect(existsSync(path.join(cwd, 'node_modules'))).toBe(false)
      const apply = await spawnSocketCli(
        binCliPath,
        cmd.filter(arg => arg !== FLAG_DRY_RUN),
        { cwd },
      )
      expect(apply.code, apply.stderr).toBe(0)
      const { changes, ...counts } = JSON.parse(stdout).data
      expect(JSON.parse(apply.stdout).data).toEqual(counts)
      const settings = parseAllDocuments(
        await promises.readFile(path.join(cwd, PNPM_WORKSPACE_YAML), 'utf8'),
      )
        .at(-1)
        ?.toJS()
      for (const change of changes) {
        if (change.path === PNPM_WORKSPACE_YAML) {
          expect(settings[change.field][change.selector]).toEqual(change.after)
        }
      }
    },
  )

  cmdit(
    ['optimize', FLAG_DRY_RUN, FLAG_JSON, FLAG_CONFIG, '{}'],
    'returns a JSON error for invalid workspace overrides',
    async cmd => {
      const cwd = await createTempFixture(pnpmFixtureDir)
      await promises.writeFile(
        path.join(cwd, PNPM_WORKSPACE_YAML),
        'packages: []\noverrides: []\n',
      )
      const { code, stdout } = await spawnSocketCli(binCliPath, cmd, { cwd })
      expect(code).toBe(1)
      expect(JSON.parse(stdout)).toMatchObject({
        ok: false,
        cause: expect.stringContaining('overrides mapping'),
      })
    },
  )

  cmdit(
    ['optimize', FLAG_PROD, FLAG_JSON, FLAG_CONFIG, '{}'],
    'retires deleted pnpm overrides when no install is needed',
    async cmd => {
      const cwd = await createTempFixture(pnpmFixtureDir)
      const workspaceFile = path.join(cwd, PNPM_WORKSPACE_YAML)
      const ledgerFile = path.join(cwd, '.socket-optimize.json')
      await promises.writeFile(
        workspaceFile,
        'packages: []\noverrides:\n  gopd: npm:@socketregistry/gopd@^1\n',
      )
      await promises.writeFile(
        ledgerFile,
        JSON.stringify({
          version: 1,
          entries: [
            {
              path: PNPM_WORKSPACE_YAML,
              field: 'overrides',
              selector: 'deleted-pin',
              value: '1',
              reason: 'Socket replacement',
            },
          ],
        }),
      )
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd,
      })
      expect(code, stderr).toBe(0)
      expect(JSON.parse(stdout).data.pkgJsonChanged).toBe(false)
      expect(
        JSON.parse(await promises.readFile(ledgerFile, 'utf8')).entries,
      ).toEqual([])
      expect(existsSync(path.join(cwd, 'node_modules'))).toBe(false)
    },
  )

  cmdit(
    ['optimize', FLAG_DRY_RUN, FLAG_PIN, FLAG_JSON, FLAG_CONFIG, '{}'],
    'pins new npm aliases to the exact versions in the registry manifest',
    async cmd => {
      const cwd = await createTempFixture(npmFixtureDir)
      const entries = getManifestData(NPM)!
      expect(entries.length).toBeGreaterThan(0)
      const dependencies = Object.fromEntries(
        entries.map(([, entry]) => [entry.package, '*']),
      )
      await promises.writeFile(
        path.join(cwd, PACKAGE_JSON),
        JSON.stringify({ name: 'pin-test', private: true, dependencies }),
      )
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd,
      })
      expect(code, stderr).toBe(0)
      const changes = JSON.parse(stdout).data.changes as OptimizationChange[]
      const pins = new Map(
        changes
          .filter(change => change.field === 'dependencies')
          .map(change => [change.selector, change.after] as const),
      )
      expect(pins.size).toBe(entries.length)
      for (const [, entry] of entries) {
        expect(pins.get(entry.package)).toBe(
          `npm:${entry.name}@${entry.version}`,
        )
      }
    },
  )

  cmdit(
    ['optimize', FLAG_DRY_RUN, FLAG_PIN, FLAG_JSON, FLAG_CONFIG, '{}'],
    'preserves a user-authored Socket registry override',
    async cmd => {
      const cwd = await createTempFixture(pnpmFixtureDir)
      await promises.writeFile(
        path.join(cwd, PNPM_WORKSPACE_YAML),
        'packages: []\noverrides:\n  gopd: npm:@socketregistry/gopd@^1\n',
      )
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
        cwd,
      })
      expect(code, stderr).toBe(0)
      expect(JSON.parse(stdout).data.changes).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ selector: 'gopd' })]),
      )
    },
  )

  cmdit(
    [
      'optimize',
      path.join(fixtureBaseDir, 'nonexistent'),
      FLAG_CONFIG,
      '{"apiToken":"fake-token"}',
    ],
    'should handle directories without package.json gracefully',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      // Should not modify any package.json since no package.json exists in the fixture path.
      const output = stdout + stderr
      expect(output.length).toBeGreaterThan(0)
      expect(code, 'should exit with code 1').toBe(1)
    },
  )

  cmdit(
    [
      'optimize',
      FLAG_DRY_RUN,
      FLAG_PIN,
      FLAG_PROD,
      FLAG_JSON,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept comprehensive flag combination',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd, {
        cwd: pnpmFixtureDir,
      })
      // For dry-run, should not modify files.
      const packageJsonPath = path.join(pnpmFixtureDir, PACKAGE_JSON)
      const packageJson = await readPackageJson(packageJsonPath)
      expect(packageJson.overrides).toBeUndefined()
      expect(stderr).toMatchInlineSnapshot(`""`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  cmdit(
    [
      'optimize',
      'fixtures/commands/optimize/basic-project',
      FLAG_CONFIG,
      '{"apiToken":"fake-token"}',
    ],
    'should handle basic project fixture',
    async cmd => {
      const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
      // Should not modify files due to version mismatch error.
      const output = stdout + stderr
      expect(output.length).toBeGreaterThan(0)
      expect(code, 'should exit with code 1').toBe(1)
    },
  )

  cmdit(
    [
      'optimize',
      FLAG_DRY_RUN,
      FLAG_PIN,
      FLAG_PROD,
      FLAG_MARKDOWN,
      FLAG_CONFIG,
      '{"apiToken":"fakeToken"}',
    ],
    'should accept pin, prod, and markdown flags together',
    async cmd => {
      const { code, stderr } = await spawnSocketCli(binCliPath, cmd, {
        cwd: pnpmFixtureDir,
      })
      // For dry-run, should not modify files.
      const packageJsonPath = path.join(pnpmFixtureDir, PACKAGE_JSON)
      const packageJson = await readPackageJson(packageJsonPath)
      expect(packageJson.overrides).toBeUndefined()
      expect(stderr).toMatchInlineSnapshot(`""`)
      expect(code, 'should exit with code 0').toBe(0)
    },
  )

  describe('non dry-run tests', () => {
    cmdit(
      ['optimize', '.', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should optimize packages and modify package.json',
      async cmd => {
        const tempDir = await createTempFixture(pnpmFixtureDir)
        try {
          const { code, stderr, stdout } = await spawnSocketCli(
            binCliPath,
            cmd,
            {
              cwd: tempDir,
            },
          )

          expect(code).toBe(0)

          // Check that package.json was modified with overrides.
          const packageJsonPath = path.join(tempDir, PACKAGE_JSON)
          const packageJson = await readPackageJson(packageJsonPath)
          expect(packageJson.overrides).toBeDefined()

          // Check that pnpm applied the override when it regenerated the lockfile.
          const packageLockPath = path.join(tempDir, PNPM_LOCK_YAML)
          expect(existsSync(path.join(tempDir, PNPM_WORKSPACE_YAML))).toBe(true)
          const lockfile = parseAllDocuments(
            await promises.readFile(packageLockPath, 'utf8'),
          )
            .at(-1)
            ?.toJS()
          expect(lockfile).toMatchObject({
            overrides: { gopd: 'npm:@socketregistry/gopd@^1' },
          })

          // Should have optimization output.
          const output = stdout + stderr
          expect(output).toMatch(/Optimizing|Adding overrides/i)
        } finally {
          // Clean up the temp directory safely.
          await trash(tempDir)
        }
      },
    )

    cmdit(
      ['optimize', '.', FLAG_PIN, FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should optimize with --pin flag and modify files',
      async cmd => {
        const tempDir = await createTempFixture(pnpmFixtureDir)
        try {
          const { code, stderr, stdout } = await spawnSocketCli(
            binCliPath,
            cmd,
            {
              cwd: tempDir,
            },
          )

          expect(code).toBe(0)

          // Verify package.json has overrides.
          const packageJsonPath = path.join(tempDir, PACKAGE_JSON)
          const packageJson = await readPackageJson(packageJsonPath)
          expect(packageJson.overrides).toBeDefined()

          // Verify pnpm-lock.yaml was updated.
          const packageLockPath = path.join(tempDir, PNPM_LOCK_YAML)
          expect(existsSync(packageLockPath)).toBe(true)

          // Should mention optimization in output.
          const output = stdout + stderr
          expect(output).toMatch(/Optimizing|Adding overrides/i)
        } finally {
          // Clean up the temp directory safely.
          await trash(tempDir)
        }
      },
    )

    cmdit(
      ['optimize', '.', FLAG_PROD, FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'writes pnpm 12 production overrides from the lockfile without node_modules',
      async cmd => {
        const tempDir = await createTempFixture(pnpmFixtureDir)
        try {
          const workspacePath = path.join(tempDir, PNPM_WORKSPACE_YAML)
          await promises.writeFile(
            workspacePath,
            '# Project settings\npackages: []\noverrides:\n  unused-package: 1.0.0 # keep this\n',
          )
          expect(existsSync(path.join(tempDir, 'node_modules'))).toBe(false)
          const { code, stderr, stdout } = await spawnSocketCli(
            binCliPath,
            cmd,
            {
              cwd: tempDir,
            },
          )

          expect(code, stderr).toBe(0)

          const settings = await promises.readFile(workspacePath, 'utf8')
          expect(settings).toContain('unused-package: 1.0.0 # keep this')
          expect(parseAllDocuments(settings).at(-1)?.toJS()).toMatchObject({
            overrides: {
              gopd: 'npm:@socketregistry/gopd@^1',
              'unused-package': '1.0.0',
            },
          })
          const inventory = await spawnSocketCli(
            binCliPath,
            [
              'optimize',
              '.',
              '--list-overrides',
              FLAG_JSON,
              FLAG_CONFIG,
              '{"apiToken":"fake-token"}',
            ],
            { cwd: tempDir },
          )
          expect(inventory.code, inventory.stderr).toBe(0)
          expect(JSON.parse(inventory.stdout).data.overrides).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                selector: 'gopd',
                owner: 'socket',
                active: true,
              }),
              expect.objectContaining({
                selector: 'unused-package',
                owner: 'untracked',
                candidate: false,
              }),
            ]),
          )
          const lockfilePath = path.join(tempDir, PNPM_LOCK_YAML)
          const lockfile = parseAllDocuments(
            await promises.readFile(lockfilePath, 'utf8'),
          )
            .at(-1)
            ?.toJS()
          expect(lockfile).toMatchObject({
            overrides: { gopd: 'npm:@socketregistry/gopd@^1' },
          })
          expect(stdout + stderr).toMatch(/Optimizing|Adding overrides/i)
        } finally {
          // Clean up the temp directory safely.
          await trash(tempDir)
        }
      },
      { timeout: process.platform === 'win32' ? 300_000 : 120_000 },
    )

    cmdit(
      [
        'optimize',
        '.',
        FLAG_PIN,
        FLAG_PROD,
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle optimize with both --pin and --prod flags',
      async cmd => {
        const tempDir = await createTempFixture(pnpmFixtureDir)
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: tempDir,
        })

        expect(code).toBe(0)

        // Check that command completed successfully (may or may not add overrides depending on available optimizations).
        const packageJsonPath = path.join(tempDir, PACKAGE_JSON)
        const packageJson = await readPackageJson(packageJsonPath)
        // Note: overrides may be undefined if no production dependencies have available optimizations..
        expect(packageJson).toBeDefined()

        // Verify pnpm-lock.yaml exists (since we're using pnpm, not npm).
        const packageLockPath = path.join(tempDir, PNPM_LOCK_YAML)
        expect(existsSync(packageLockPath)).toBe(true)

        // Should have optimization output.
        const output = stdout + stderr
        expect(output).toMatch(/Optimizing|Adding overrides/i)
      },
      { timeout: process.platform === 'win32' ? 300_000 : 120_000 },
    )

    cmdit(
      ['optimize', '.', FLAG_JSON, FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should handle optimize with --json output format',
      async cmd => {
        const tempDir = await createTempFixture(pnpmFixtureDir)
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: tempDir,
        })

        expect(code).toBe(0)

        // Verify package.json has overrides.
        const packageJsonPath = path.join(tempDir, PACKAGE_JSON)
        const packageJson = await readPackageJson(packageJsonPath)
        expect(packageJson.overrides).toBeDefined()

        // Verify pnpm-lock.yaml was updated.
        const packageLockPath = path.join(tempDir, PNPM_LOCK_YAML)
        expect(existsSync(packageLockPath)).toBe(true)
      },
    )

    cmdit(
      [
        'optimize',
        '.',
        FLAG_MARKDOWN,
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should handle optimize with --markdown output format',
      async cmd => {
        const tempDir = await createTempFixture(pnpmFixtureDir)
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: tempDir,
        })

        expect(code).toBe(0)

        // Verify package.json has overrides.
        const packageJsonPath = path.join(tempDir, PACKAGE_JSON)
        const packageJson = await readPackageJson(packageJsonPath)
        expect(packageJson.overrides).toBeDefined()

        // Verify pnpm-lock.yaml was updated.
        const packageLockPath = path.join(tempDir, PNPM_LOCK_YAML)
        expect(existsSync(packageLockPath)).toBe(true)

        // Should have regular output (markdown flag doesn't change console output).
        const output = stdout + stderr
        expect(output).toMatch(/Optimizing|Adding overrides/i)
      },
    )

    cmdit(
      ['optimize', '.', FLAG_CONFIG, '{"apiToken":"fake-token"}'],
      'should handle npm projects with cwd correctly',
      async () => {
        const tempDir = await createTempFixture(npmFixtureDir)
        const { code, stderr, stdout } = await spawnSocketCli(
          binCliPath,
          ['optimize', tempDir, FLAG_CONFIG, '{"apiToken":"fake-token"}'],
          { cwd: tmpdir() },
        )
        expect(code, stderr).toBe(0)
        const pkg = await readPackageJson(path.join(tempDir, PACKAGE_JSON))
        expect(pkg.overrides).toBeDefined()
        expect(existsSync(path.join(tempDir, PACKAGE_LOCK_JSON))).toBe(true)
        expect(stdout + stderr).toMatch(/Optimizing|Adding overrides/i)
      },
    )
  })

  describe('error handling and usability tests', () => {
    cmdit(
      [
        'optimize',
        '/nonexistent/path',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should show clear error for non-existent directory',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
        expect(code).toBe(1)
      },
    )

    cmdit(
      ['optimize', FLAG_DRY_RUN, FLAG_CONFIG, '{}'],
      'should show clear error when API token is missing',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: pnpmFixtureDir,
        })
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
        expect(code, 'should exit with code 0 when no token').toBe(0)
      },
    )

    cmdit(
      ['optimize', FLAG_DRY_RUN, FLAG_CONFIG, '{"apiToken":""}'],
      'should show clear error when API token is empty',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: pnpmFixtureDir,
        })
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
        expect(code, 'should exit with code 0 with empty token').toBe(0)
      },
    )

    cmdit(
      [
        'optimize',
        '.',
        FLAG_DRY_RUN,
        FLAG_PIN,
        FLAG_PROD,
        FLAG_JSON,
        FLAG_MARKDOWN,
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should show clear error when conflicting output flags are used',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: pnpmFixtureDir,
        })
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
        expect(code).toBe(0)
      },
    )

    cmdit(
      [
        'optimize',
        '.',
        FLAG_DRY_RUN,
        '--unknown-flag',
        FLAG_CONFIG,
        '{"apiToken":"fake-token"}',
      ],
      'should show helpful error for unknown flags',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: pnpmFixtureDir,
        })
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
        expect(code).toBe(0)
      },
    )

    cmdit(
      ['optimize', '.', FLAG_CONFIG, '{"apiToken":"invalid-token-format"}'],
      'should handle invalid API token gracefully',
      async cmd => {
        const tempDir = await createTempFixture(pnpmFixtureDir)
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd, {
          cwd: tempDir,
        })
        expect(code).toBe(0)
        const output = stdout + stderr
        // Should show authentication or token-related error.
        expect(output.length).toBeGreaterThan(0)
      },
    )

    cmdit(
      ['optimize', FLAG_PIN, FLAG_PROD, FLAG_HELP, FLAG_CONFIG, '{}'],
      'should prioritize help over other flags',
      async cmd => {
        const { code, stdout } = await spawnSocketCli(binCliPath, cmd)
        expect(stdout).toContain(
          'Optimize dependencies or shrink PNG and SVG files',
        )
        expect(code).toBe(0)
      },
    )

    cmdit(
      ['optimize', FLAG_VERSION, FLAG_CONFIG, '{}'],
      'should show version information',
      async cmd => {
        const { code, stderr, stdout } = await spawnSocketCli(binCliPath, cmd)
        const output = stdout + stderr
        expect(output.length).toBeGreaterThan(0)
        expect(
          code,
          'should exit with non-zero code for version mismatch',
        ).toBeGreaterThan(0)
      },
    )
  })
})

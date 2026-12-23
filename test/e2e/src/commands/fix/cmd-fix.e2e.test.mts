import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect } from 'vitest'

import constants, { FLAG_ID } from '../../../../../src/constants.mts'
import { logger } from '../../../../../src/utils/logger.mts'
import { withLoopbackApi } from '../../../../utils/loopback-api.mts'
import { cmdit, spawnSocketCli, testPath } from '../../../../utils.mts'

const fixtureBaseDir = path.join(testPath, 'fixtures/commands/fix')
const systemTmpDir = tmpdir()

/**
 * Get environment variables for E2E test subprocess.
 * Includes API token and explicitly unsets proxy variables that Vitest sets.
 */
function getTestEnv(apiToken: string): Record<string, string | undefined> {
  return {
    SOCKET_CLI_API_TOKEN: apiToken,
    SOCKET_CLI_API_BASE_URL: process.env['SOCKET_CLI_API_BASE_URL'],
    // Vitest sets HTTP_PROXY/HTTPS_PROXY for internal use, but we need to unset them
    // for E2E tests to hit the real Socket API directly.
    HTTP_PROXY: undefined,
    HTTPS_PROXY: undefined,
    http_proxy: undefined,
    https_proxy: undefined,
    SOCKET_CLI_API_PROXY: undefined,
    // A firewall proxy (e.g. sfw in CI) also points these at its own CA, which
    // then becomes the only trusted root for direct connections.
    GIT_SSL_CAINFO: undefined,
    PIP_CERT: undefined,
    SSL_CERT_DIR: undefined,
    SSL_CERT_FILE: undefined,
  }
}

/**
 * Create a temporary copy of a fixture directory for testing.
 * This allows tests to modify the fixture without affecting the original.
 * Uses system temp directory with a unique identifier.
 */
async function createTempFixtureCopy(
  fixtureName: string,
): Promise<{ cleanup: () => Promise<void>; path: string }> {
  const sourceDir = path.join(fixtureBaseDir, fixtureName)
  const uniqueId = randomUUID()
  const tempDir = path.join(
    systemTmpDir,
    `socket-cli-e2e-${fixtureName}-${uniqueId}`,
  )

  await fs.cp(sourceDir, tempDir, { recursive: true })

  return {
    cleanup: async () => {
      try {
        await fs.rm(tempDir, { force: true, recursive: true })
      } catch (e) {
        logger.warn(`Failed to clean up temp dir ${tempDir}:`, e)
      }
    },
    path: tempDir,
  }
}

/**
 * Read and parse package.json from a directory.
 */
async function readPackageJson(dir: string): Promise<{
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}> {
  const packageJsonPath = path.join(dir, 'package.json')
  const content = await fs.readFile(packageJsonPath, 'utf8')
  return JSON.parse(content)
}

/**
 * Read requirements.txt from a directory.
 */
async function readRequirementsTxt(dir: string): Promise<string[]> {
  const requirementsPath = path.join(dir, 'requirements.txt')
  const content = await fs.readFile(requirementsPath, 'utf8')
  return content
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
}

/**
 * Extract version from a dependency string.
 * Examples:
 *   "^1.2.3" -> "1.2.3"
 *   "~4.17.20" -> "4.17.20"
 *   "4.17.20" -> "4.17.20"
 */
function extractVersion(versionStr: string): string {
  return versionStr.replace(/^[\^~>=<]/, '').trim()
}

/**
 * Compare two semantic versions.
 * Returns:
 *   1 if v1 > v2
 *   0 if v1 === v2
 *  -1 if v1 < v2
 */
function compareVersions(v1: string, v2: string): number {
  const v1Parts = v1.split('.').map(Number)
  const v2Parts = v2.split('.').map(Number)
  const maxLength = Math.max(v1Parts.length, v2Parts.length)

  for (let i = 0; i < maxLength; i += 1) {
    const v1Part = v1Parts[i] || 0
    const v2Part = v2Parts[i] || 0

    if (v1Part > v2Part) {
      return 1
    }
    if (v1Part < v2Part) {
      return -1
    }
  }

  return 0
}

/**
 * Helper to log command output for debugging.
 * Logs stdout and stderr to help diagnose test failures.
 */
function logCommandOutput(code: number, stdout: string, stderr: string): void {
  logger.error(`Command failed with code ${code}`)
  logger.error('stdout:', stdout)
  logger.error('stderr:', stderr)
}

const describeWithApiToken = process.env.SOCKET_CLI_API_TOKEN
  ? describe
  : describe.skip

describeWithApiToken('socket fix (E2E tests)', async () => {
  const { binCliPath } = constants
  const testTimeout = 120_000
  const apiToken = process.env['SOCKET_CLI_API_TOKEN'] ?? ''

  describe('JavaScript projects', () => {
    cmdit(
      ['fix', '.'],
      'should fix all vulnerabilities in JavaScript project',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-js')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const beforePkg = await readPackageJson(tempFixture.path)
          const beforeLodashVersion = beforePkg.dependencies?.['lodash']

          expect(beforeLodashVersion).toBe('4.17.20')

          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          const afterPkg = await readPackageJson(tempFixture.path)
          const afterLodashVersion = afterPkg.dependencies?.['lodash']

          expect(afterLodashVersion).toBeDefined()

          const beforeVersion = extractVersion(beforeLodashVersion!)
          const afterVersion = extractVersion(afterLodashVersion!)
          const comparison = compareVersions(afterVersion, beforeVersion)

          expect(
            comparison,
            `lodash should be upgraded from ${beforeVersion} to ${afterVersion}`,
          ).toBeGreaterThan(0)

          expect(
            existsSync(path.join(tempFixture.path, 'package-lock.json')),
            'package-lock.json should exist',
          ).toBe(true)

          logger.info(
            `\nSuccessfully upgraded lodash from ${beforeVersion} to ${afterVersion}`,
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )

    cmdit(
      ['fix', '--output-file', 'socket-fix-output.json', '.'],
      'should fix vulnerabilities and write output file with fixes result',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-js')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const beforePkg = await readPackageJson(tempFixture.path)
          const beforeLodashVersion = beforePkg.dependencies?.['lodash']

          expect(beforeLodashVersion).toBe('4.17.20')

          const outputFilePath = path.join(
            tempFixture.path,
            'socket-fix-output.json',
          )

          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          const afterPkg = await readPackageJson(tempFixture.path)
          const afterLodashVersion = afterPkg.dependencies?.['lodash']

          expect(afterLodashVersion).toBeDefined()

          const beforeVersion = extractVersion(beforeLodashVersion!)
          const afterVersion = extractVersion(afterLodashVersion!)
          const comparison = compareVersions(afterVersion, beforeVersion)

          expect(
            comparison,
            `lodash should be upgraded from ${beforeVersion} to ${afterVersion}`,
          ).toBeGreaterThan(0)

          // Verify that the output file exists and contains valid JSON.
          expect(existsSync(outputFilePath), 'output file should exist').toBe(
            true,
          )

          const outputContent = await fs.readFile(outputFilePath, 'utf8')
          const outputJson = JSON.parse(outputContent)

          // Verify that the output contains fix result data, not just { fixed: true }.
          expect(outputJson).toBeDefined()
          expect(typeof outputJson).toBe('object')

          // The output should contain at least some structure indicating fixes were performed.
          // We can't assert exact structure as it depends on Coana's output format,
          // but we can verify it's not empty and is more than just a boolean.
          expect(Object.keys(outputJson).length).toBeGreaterThan(0)

          logger.info(
            `\nSuccessfully upgraded lodash from ${beforeVersion} to ${afterVersion} and wrote output file`,
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )

    cmdit(
      ['fix', FLAG_ID, 'GHSA-35jh-r3h4-6jhm', '.'],
      'should fix specific GHSA vulnerability in JavaScript project',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-js')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const beforePkg = await readPackageJson(tempFixture.path)
          const beforeLodashVersion = beforePkg.dependencies?.['lodash']

          expect(beforeLodashVersion).toBe('4.17.20')

          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          const afterPkg = await readPackageJson(tempFixture.path)
          const afterLodashVersion = afterPkg.dependencies?.['lodash']

          expect(afterLodashVersion).toBeDefined()

          const beforeVersion = extractVersion(beforeLodashVersion!)
          const afterVersion = extractVersion(afterLodashVersion!)
          const comparison = compareVersions(afterVersion, beforeVersion)

          expect(
            comparison,
            `lodash should be upgraded from ${beforeVersion} to ${afterVersion}`,
          ).toBeGreaterThan(0)

          logger.info(
            `\nSuccessfully fixed GHSA-35jh-r3h4-6jhm by upgrading lodash from ${beforeVersion} to ${afterVersion}`,
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )

    cmdit(
      ['fix', FLAG_ID, 'CVE-2021-23337', '.'],
      'should convert CVE to GHSA and fix JavaScript project',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-js')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const beforePkg = await readPackageJson(tempFixture.path)
          const beforeLodashVersion = beforePkg.dependencies?.['lodash']

          expect(beforeLodashVersion).toBe('4.17.20')

          const requests = await withLoopbackApi(
            [{ data: [{ ghsa_id: 'GHSA-35jh-r3h4-6jhm' }] }],
            async githubApiUrl => {
              const result = await spawnSocketCli(binCliPath, cmd, {
                cwd: tempFixture.path,
                env: {
                  ...getTestEnv(apiToken),
                  DISABLE_GITHUB_CACHE: '1',
                  GITHUB_API_URL: githubApiUrl.replace(/\/$/u, ''),
                },
              })
              stdout = result.stdout
              stderr = result.stderr
              code = result.code
            },
          )
          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          expect(requests).toEqual([
            {
              body: undefined,
              method: 'GET',
              path: '/v0/advisories',
              query: { cve_id: 'CVE-2021-23337', per_page: '1' },
            },
          ])

          const afterPkg = await readPackageJson(tempFixture.path)
          const afterLodashVersion = afterPkg.dependencies?.['lodash']

          expect(afterLodashVersion).toBeDefined()

          const beforeVersion = extractVersion(beforeLodashVersion!)
          const afterVersion = extractVersion(afterLodashVersion!)
          const comparison = compareVersions(afterVersion, beforeVersion)

          expect(
            comparison,
            `lodash should be upgraded from ${beforeVersion} to ${afterVersion}`,
          ).toBeGreaterThan(0)

          logger.info(
            `\nSuccessfully converted CVE-2021-23337 to GHSA and fixed by upgrading lodash from ${beforeVersion} to ${afterVersion}`,
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )

    cmdit(
      ['fix', '--silence', '--json', '.'],
      'should output only parseable JSON when --silence and --json flags are used',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-js')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          // Verify stdout is valid JSON and nothing else.
          const trimmedStdout = stdout.trim()
          expect(
            trimmedStdout.length,
            'stdout should not be empty',
          ).toBeGreaterThan(0)

          let parsedJson: unknown
          try {
            parsedJson = JSON.parse(trimmedStdout)
          } catch {
            // Log the actual output to help debug what extra content was included.
            logger.error('stdout is not valid JSON:', trimmedStdout)
            throw new Error(
              `Expected stdout to be valid JSON, but got: ${trimmedStdout.slice(0, 200)}...`,
            )
          }

          expect(parsedJson).toBeDefined()
          expect(typeof parsedJson).toBe('object')

          // Verify stderr is empty (no extra logging output).
          expect(
            stderr.trim(),
            'stderr should be empty when --silence is used',
          ).toBe('')

          logger.info(
            '\nSuccessfully verified --silence --json outputs only JSON',
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )
  })

  describe('--package-managers filter', () => {
    cmdit(
      ['fix', '--package-managers', 'NPM', '.'],
      'should fix only the npm-managed artifact when --package-managers NPM is set',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-multipm')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const npmAppDir = path.join(tempFixture.path, 'npm-app')
          const pnpmAppDir = path.join(tempFixture.path, 'pnpm-app')

          const beforeNpmPkg = await readPackageJson(npmAppDir)
          const beforePnpmPkg = await readPackageJson(pnpmAppDir)

          expect(beforeNpmPkg.dependencies?.['lodash']).toBe('4.17.20')
          expect(beforePnpmPkg.dependencies?.['axios']).toBe('0.21.0')

          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          const afterNpmPkg = await readPackageJson(npmAppDir)
          const afterPnpmPkg = await readPackageJson(pnpmAppDir)

          // npm-app's lodash should be upgraded.
          const afterLodash = afterNpmPkg.dependencies?.['lodash']
          expect(afterLodash).toBeDefined()
          expect(
            compareVersions(extractVersion(afterLodash!), '4.17.20'),
            `lodash should be upgraded from 4.17.20 to ${afterLodash}`,
          ).toBeGreaterThan(0)

          // pnpm-app's axios should remain unchanged (filtered out by --package-managers NPM).
          expect(
            afterPnpmPkg.dependencies?.['axios'],
            'pnpm-app axios should not be touched when --package-managers NPM is set',
          ).toBe('0.21.0')

          logger.info(
            `\n--package-managers NPM upgraded npm-app lodash to ${afterLodash} and left pnpm-app axios untouched`,
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )

    cmdit(
      ['fix', '--package-managers', 'PNPM', '.'],
      'should fix only the pnpm-managed artifact when --package-managers PNPM is set',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-multipm')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const npmAppDir = path.join(tempFixture.path, 'npm-app')
          const pnpmAppDir = path.join(tempFixture.path, 'pnpm-app')

          const beforeNpmPkg = await readPackageJson(npmAppDir)
          const beforePnpmPkg = await readPackageJson(pnpmAppDir)

          expect(beforeNpmPkg.dependencies?.['lodash']).toBe('4.17.20')
          expect(beforePnpmPkg.dependencies?.['axios']).toBe('0.21.0')

          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          const afterNpmPkg = await readPackageJson(npmAppDir)
          const afterPnpmPkg = await readPackageJson(pnpmAppDir)

          // pnpm-app's axios should be upgraded.
          const afterAxios = afterPnpmPkg.dependencies?.['axios']
          expect(afterAxios).toBeDefined()
          expect(
            compareVersions(extractVersion(afterAxios!), '0.21.0'),
            `axios should be upgraded from 0.21.0 to ${afterAxios}`,
          ).toBeGreaterThan(0)

          // npm-app's lodash should remain unchanged (filtered out by --package-managers PNPM).
          expect(
            afterNpmPkg.dependencies?.['lodash'],
            'npm-app lodash should not be touched when --package-managers PNPM is set',
          ).toBe('4.17.20')

          logger.info(
            `\n--package-managers PNPM upgraded pnpm-app axios to ${afterAxios} and left npm-app lodash untouched`,
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )

    cmdit(
      ['fix', '--package-managers', 'NOT_A_REAL_PM', '.'],
      'should fail fast with a clear error when --package-managers value is invalid',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-multipm')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          const output = stdout + stderr
          expect(output).toContain('Invalid package manager')
          expect(code, 'should exit with non-zero code').not.toBe(0)
        } catch (e) {
          if (code === 0) {
            logCommandOutput(code, stdout, stderr)
          }
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )
  })

  describe('Python projects', () => {
    cmdit(
      ['fix', '.'],
      'should fix all vulnerabilities in Python project',
      async cmd => {
        const tempFixture = await createTempFixtureCopy('e2e-test-py')
        let stdout = ''
        let stderr = ''
        let code = -1

        try {
          const beforeReqs = await readRequirementsTxt(tempFixture.path)
          const beforeDjango = beforeReqs.find(line =>
            line.startsWith('django'),
          )

          expect(beforeDjango).toBeDefined()
          expect(beforeDjango).toContain('3.0.0')

          const result = await spawnSocketCli(binCliPath, cmd, {
            cwd: tempFixture.path,
            env: getTestEnv(apiToken),
          })
          stdout = result.stdout
          stderr = result.stderr
          code = result.code

          if (code !== 0) {
            logCommandOutput(code, stdout, stderr)
          }

          expect(code, 'should exit with code 0').toBe(0)

          const afterReqs = await readRequirementsTxt(tempFixture.path)
          const afterDjango = afterReqs.find(line => line.startsWith('django'))

          expect(afterDjango).toBeDefined()

          const beforeMatch = beforeDjango!.match(/django==([0-9.]+)/)
          const afterMatch = afterDjango!.match(/django==([0-9.]+)/)

          expect(beforeMatch).toBeDefined()
          expect(afterMatch).toBeDefined()

          const beforeVersion = beforeMatch![1]!
          const afterVersion = afterMatch![1]!
          const comparison = compareVersions(afterVersion, beforeVersion)

          expect(
            comparison,
            `django should be upgraded from ${beforeVersion} to ${afterVersion}`,
          ).toBeGreaterThan(0)

          logger.info(
            `\nSuccessfully upgraded django from ${beforeVersion} to ${afterVersion}`,
          )
        } catch (e) {
          // Log output on any failure — including exit-0 runs whose later
          // assertions fail (e.g. a silent no-op upgrade).
          logCommandOutput(code, stdout, stderr)
          throw e
        } finally {
          await tempFixture.cleanup()
        }
      },
      { timeout: testTimeout },
    )
  })
})

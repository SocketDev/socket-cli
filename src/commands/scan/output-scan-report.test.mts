import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  outputScanReport,
  toJsonReport,
  toMarkdownReport,
} from './output-scan-report.mts'
import { SOCKET_WEBSITE_URL } from '../../constants.mjs'
import { setCiExitCodePolicy } from '../../utils/ci-exit-code.mts'

import type { ScanReport } from './generate-report.mts'

const { mockGenerateReport } = vi.hoisted(() => ({
  mockGenerateReport: vi.fn(),
}))

vi.mock('./generate-report.mts', () => ({
  generateReport: mockGenerateReport,
}))

describe('output-scan-report', () => {
  describe('toJsonReport', () => {
    it('should be able to generate a healthy json report', () => {
      expect(toJsonReport(getHealthyReport())).toMatchInlineSnapshot(`
        "{
          "ok": true,
          "data": {
            "alerts": {},
            "healthy": true,
            "options": {
              "fold": "none",
              "reportLevel": "warn"
            },
            "orgSlug": "fakeOrg",
            "scanId": "scan-ai-dee"
          }
        }
        "
      `)
    })

    it('should be able to generate an unhealthy json report', () => {
      expect(toJsonReport(getUnhealthyReport())).toMatchInlineSnapshot(`
        "{
          "ok": true,
          "data": {
            "alerts": {
              "npm": {
                "tslib": {
                  "1.14.1": {
                    "package/which.js": {
                      "envVars at 54:72": {
                        "manifest": [
                          "package-lock.json"
                        ],
                        "policy": "error",
                        "type": "envVars",
                        "url": "https://socket.dev/npm/package/tslib/1.14.1"
                      },
                      "envVars at 200:250": {
                        "manifest": [
                          "package-lock.json"
                        ],
                        "policy": "error",
                        "type": "envVars",
                        "url": "https://socket.dev/npm/package/tslib/1.14.1"
                      }
                    }
                  }
                }
              }
            },
            "healthy": false,
            "options": {
              "fold": "none",
              "reportLevel": "warn"
            },
            "orgSlug": "fakeOrg",
            "scanId": "scan-ai-dee"
          }
        }
        "
      `)
    })
  })

  describe('toJsonReport', () => {
    it('should be able to generate a healthy md report', () => {
      expect(toMarkdownReport(getHealthyReport())).toMatchInlineSnapshot(`
        "# Scan Policy Report

        This report tells you whether the results of a Socket scan results violate the
        security policy set by your organization.

        ## Health status

        The scan *PASSES* all requirements set by your security policy.

        ## Settings

        Configuration used to generate this report:

        - Organization: fakeOrg
        - Scan ID: scan-ai-dee
        - Alert folding: none
        - Minimal policy level for alert to be included in report: warn
        - Include license alerts: no

        ## Alerts

        The scan contained no alerts with a policy set to at least "warn".
        "
      `)
    })

    it('should be able to generate an unhealthy md report', () => {
      expect(toMarkdownReport(getUnhealthyReport())).toMatchInlineSnapshot(`
        "# Scan Policy Report

        This report tells you whether the results of a Socket scan results violate the
        security policy set by your organization.

        ## Health status

        The scan *VIOLATES* one or more policies set to the "error" level.

        ## Settings

        Configuration used to generate this report:

        - Organization: fakeOrg
        - Scan ID: scan-ai-dee
        - Alert folding: none
        - Minimal policy level for alert to be included in report: warn
        - Include license alerts: no

        ## Alerts

        All the alerts from the scan with a policy set to at least "warn".

        | ------ | ---------- | ------- | ------- | ------------------------------------------- | ----------------- |
        | Policy | Alert Type | Package | Version | URL                                         | Manifest file     |
        | ------ | ---------- | ------- | ------- | ------------------------------------------- | ----------------- |
        | error  | envVars    | tslib   | 1.14.1  | https://socket.dev/npm/package/tslib/1.14.1 | package-lock.json |
        | error  | envVars    | tslib   | 1.14.1  | https://socket.dev/npm/package/tslib/1.14.1 | package-lock.json |
        | ------ | ---------- | ------- | ------- | ------------------------------------------- | ----------------- |
        "
      `)
    })
  })

  describe('outputScanReport exit code behavior', () => {
    const originalExitCode = process.exitCode

    beforeEach(() => {
      process.exitCode = undefined
      vi.clearAllMocks()
    })

    afterEach(() => {
      setCiExitCodePolicy(undefined)
      process.exitCode = originalExitCode
    })

    it('sets exit code to 1 when report is unhealthy', async () => {
      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getUnhealthyReport(),
      })

      await outputScanReport(
        {
          ok: true,
          data: { scan: [] },
        } as any,
        {
          orgSlug: 'test-org',
          scanId: 'test-scan',
          includeLicensePolicy: false,
          outputKind: 'json',
          filepath: '-',
          fold: 'none',
          reportLevel: 'error',
          short: false,
        },
      )

      expect(process.exitCode).toBe(1)
    })

    it('does not set exit code when report is healthy', async () => {
      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getHealthyReport(),
      })

      await outputScanReport(
        {
          ok: true,
          data: { scan: [] },
        } as any,
        {
          orgSlug: 'test-org',
          scanId: 'test-scan',
          includeLicensePolicy: false,
          outputKind: 'json',
          filepath: '-',
          fold: 'none',
          reportLevel: 'error',
          short: false,
        },
      )

      expect(process.exitCode).toBeUndefined()
    })

    it('lets --disable-blocking make an unhealthy report non-blocking', async () => {
      setCiExitCodePolicy({ disableBlocking: true })
      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getUnhealthyReport(),
      })

      await outputScanReport(
        {
          ok: true,
          data: { scan: [] },
        } as any,
        {
          orgSlug: 'test-org',
          scanId: 'test-scan',
          includeLicensePolicy: false,
          outputKind: 'json',
          filepath: '-',
          fold: 'none',
          reportLevel: 'error',
          short: false,
        },
      )

      expect(process.exitCode).toBe(0)
    })

    it('remaps API failures to the configured code', async () => {
      setCiExitCodePolicy({
        disableBlocking: false,
        exitCodeOnApiError: 42,
      })

      await outputScanReport(
        { ok: false, message: 'API failure' },
        {
          orgSlug: 'test-org',
          scanId: 'test-scan',
          includeLicensePolicy: false,
          outputKind: 'json',
          filepath: '-',
          fold: 'none',
          reportLevel: 'error',
          short: false,
        },
      )

      expect(process.exitCode).toBe(42)
    })

    it('writes GitLab output to nested custom paths without changing policy exit behavior', async () => {
      const previousExitCode = process.exitCode
      const tempDir = await mkdtemp(join(tmpdir(), 'socket-gitlab-report-'))
      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getUnhealthyReport(),
      })

      try {
        await outputScanReport(
          {
            ok: true,
            data: { scan: [] },
          } as any,
          {
            orgSlug: 'test-org',
            scanId: 'test-scan',
            includeLicensePolicy: false,
            outputKind: 'json',
            filepath: '-',
            fold: 'none',
            reportLevel: 'error',
            short: false,
            enableGitlabSecurity: true,
            gitlabSecurityFile: join(
              tempDir,
              'nested',
              'reports',
              'gl-report.json',
            ),
          },
        )

        const report = JSON.parse(
          await readFile(
            join(tempDir, 'nested', 'reports', 'gl-report.json'),
            'utf8',
          ),
        ) as { version: string; vulnerabilities: unknown[] }
        expect(report.version).toBe('15.0.0')
        expect(report.vulnerabilities).toEqual([])
        expect(process.exitCode).toBe(1)
      } finally {
        process.exitCode = previousExitCode
        await rm(tempDir, { recursive: true, force: true })
      }
    })

    it('rejects equivalent Socket and GitLab output paths before writing either report', async () => {
      const previousExitCode = process.exitCode
      const tempDir = await mkdtemp(join(tmpdir(), 'socket-gitlab-collision-'))
      const gitlabPath = join(tempDir, 'report.json')
      const socketPath = join(tempDir, 'nested', '..', 'report.json')

      try {
        await outputScanReport(
          {
            ok: true,
            data: { scan: [] },
          } as any,
          {
            orgSlug: 'test-org',
            scanId: 'test-scan',
            includeLicensePolicy: false,
            outputKind: 'json',
            filepath: socketPath,
            fold: 'none',
            reportLevel: 'error',
            short: false,
            enableGitlabSecurity: true,
            gitlabSecurityFile: gitlabPath,
          },
        )

        await expect(readFile(gitlabPath, 'utf8')).rejects.toThrow()
        expect(mockGenerateReport).not.toHaveBeenCalled()
        expect(process.exitCode).toBe(1)
      } finally {
        process.exitCode = previousExitCode
        await rm(tempDir, { recursive: true, force: true })
      }
    })
  })
})

function getHealthyReport(): ScanReport {
  return {
    alerts: new Map(),
    healthy: true,
    options: {
      fold: 'none',
      reportLevel: 'warn',
    },
    orgSlug: 'fakeOrg',
    scanId: 'scan-ai-dee',
  }
}

function getUnhealthyReport(): ScanReport {
  return {
    alerts: new Map([
      [
        'npm',
        new Map([
          [
            'tslib',
            new Map([
              [
                '1.14.1',
                new Map([
                  [
                    'package/which.js',
                    new Map([
                      [
                        'envVars at 54:72',
                        {
                          manifest: ['package-lock.json'],
                          policy: 'error' as const,
                          type: 'envVars',
                          url: `${SOCKET_WEBSITE_URL}/npm/package/tslib/1.14.1`,
                        },
                      ],
                      [
                        'envVars at 200:250',
                        {
                          manifest: ['package-lock.json'],
                          policy: 'error' as const,
                          type: 'envVars',
                          url: `${SOCKET_WEBSITE_URL}/npm/package/tslib/1.14.1`,
                        },
                      ],
                    ]),
                  ],
                ]),
              ],
            ]),
          ],
        ]),
      ],
    ]),
    healthy: false,
    options: {
      fold: 'none',
      reportLevel: 'warn',
    },
    orgSlug: 'fakeOrg',
    scanId: 'scan-ai-dee',
  }
}

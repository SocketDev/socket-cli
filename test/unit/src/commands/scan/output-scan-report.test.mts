import fs, { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  flattenReportAlerts,
  formatAlertTable,
  outputScanReport,
  toJsonReport,
  toMarkdownReport,
} from '../../../../../src/commands/scan/output-scan-report.mts'
import { SOCKET_WEBSITE_URL } from '../../../../../src/constants.mjs'
import { setCiExitCodePolicy } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { ScanReport } from '../../../../../src/commands/scan/generate-report.mts'

const reportConfig = (overrides: Record<string, unknown> = {}) => ({
  orgSlug: 'test-org',
  scanId: 'test-scan',
  includeLicensePolicy: false,
  outputKind: 'text',
  filepath: '-',
  fold: 'none',
  reportLevel: 'error',
  short: false,
  ...overrides,
})

const { mockApiFetch, postSlack, queryApiSafeJson } = vi.hoisted(() => {
  const apiFetch = vi.fn()
  return {
    mockApiFetch: apiFetch,
    postSlack: apiFetch,
    queryApiSafeJson: vi.fn(),
  }
})
vi.mock('../../../../../src/utils/api.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/api.mts')
  >()),
  apiFetch: postSlack,
  queryApiSafeJson,
}))

const { mockGenerateReport } = vi.hoisted(() => ({
  mockGenerateReport: vi.fn(),
}))

vi.mock('../../../../../src/commands/scan/generate-report.mts', () => ({
  generateReport: mockGenerateReport,
}))

describe('output-scan-report', () => {
  it('flattens nested alert maps with package fallbacks and joined manifests', () => {
    const report = getUnhealthyReport()
    const rows = flattenReportAlerts(report)

    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      alertType: 'envVars',
      manifest: 'package-lock.json',
      packageName: 'tslib',
      packageVersion: '1.14.1',
      policy: 'error',
    })
  })

  it('formats alert table headers and adds the package URL on its own row', () => {
    expect(
      formatAlertTable([
        {
          alertType: 'envVars',
          manifest: 'package-lock.json and yarn.lock',
          packageName: 'tslib',
          packageVersion: '1.14.1',
          policy: 'error',
          url: 'https://socket.dev/npm/package/tslib/1.14.1',
        },
      ]),
    ).toEqual([
      '  POLICY  ALERT TYPE  PACKAGE  VERSION  MANIFEST FILE',
      '  ------  ----------  -------  -------  -------------------------------',
      '  error   envVars     tslib    1.14.1   package-lock.json and yarn.lock',
      '    https://socket.dev/npm/package/tslib/1.14.1',
    ])
  })

  it('formats an empty alert table without adding package rows', () => {
    expect(formatAlertTable([])).toEqual([
      '  POLICY  ALERT TYPE  PACKAGE  VERSION  MANIFEST FILE',
      '  ------  ----------  -------  -------  -------------',
    ])
  })

  it('uses alert wording for a single report row', async () => {
    const report = getUnhealthyReport()
    report.alerts = new Map([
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
                    ]),
                  ],
                ]),
              ],
            ]),
          ],
        ]),
      ],
    ])
    mockGenerateReport.mockReturnValue({ ok: true, data: report })
    const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)

    await outputScanReport(
      { ok: true, data: { scan: [] } },
      {
        orgSlug: 'test-org',
        scanId: 'test-scan',
        includeLicensePolicy: false,
        outputKind: 'text',
        filepath: '-',
        fold: 'none',
        reportLevel: 'error',
        short: false,
      },
    )

    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 alert with'))
    log.mockRestore()
    process.exitCode = undefined
  })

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
      vi.unstubAllEnvs()
      process.exitCode = originalExitCode
    })

    it('saves branch scan artifacts without a comparison', async () => {
      const folder = await mkdtemp(join(tmpdir(), 'socket-branch-report-'))
      const jsonFile = join(folder, 'report.json')
      const summaryFile = join(folder, 'summary.txt')
      const reportLinkFile = join(folder, 'link.txt')
      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getUnhealthyReport(),
      })
      try {
        const outcome = await outputScanReport(
          { ok: true, data: { scan: [] } },
          {
            orgSlug: 'test-org',
            scanId: 'test-scan',
            includeLicensePolicy: false,
            outputKind: 'json',
            filepath: '-',
            fold: 'none',
            reportLevel: 'error',
            reportOnly: true,
            short: false,
            scanUrl: 'https://example.org/report?q=1#section',
            companionPaths: { jsonFile, summaryFile, reportLinkFile },
          },
        )

        expect(JSON.parse(await readFile(jsonFile, 'utf8'))).toMatchObject({
          ok: true,
          data: { healthy: false },
        })
        expect(outcome?.reportUrl).toBe(
          'https://example.org/report?q=1#section',
        )
        expect(await readFile(summaryFile, 'utf8')).toContain('envVars')
        expect(await readFile(reportLinkFile, 'utf8')).toBe(
          'https://example.org/report?q=1#section\n',
        )
        expect(process.exitCode).toBeUndefined()
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    })

    it('keeps the branch scan link and SBOM when the report could not be fetched', async () => {
      const folder = await mkdtemp(join(tmpdir(), 'socket-branch-report-'))
      const jsonFile = join(folder, 'report.json')
      const summaryFile = join(folder, 'summary.txt')
      const reportLinkFile = join(folder, 'link.txt')
      const sbomFile = join(folder, 'sbom.json')
      queryApiSafeJson.mockResolvedValueOnce({
        ok: true,
        data: { bomFormat: 'CycloneDX' },
      })
      try {
        const failure = { ok: false, message: 'Report unavailable' } as const
        await outputScanReport(failure, {
          orgSlug: 'test-org',
          scanId: 'test-scan',
          includeLicensePolicy: false,
          outputKind: 'json',
          filepath: '-',
          fold: 'none',
          reportLevel: 'error',
          short: false,
          companionPaths: { jsonFile, summaryFile, reportLinkFile, sbomFile },
        })

        expect(JSON.parse(await readFile(jsonFile, 'utf8'))).toEqual(failure)
        expect(await readFile(summaryFile, 'utf8')).toBe(
          'Scan failed: Report unavailable\n',
        )
        expect(await readFile(reportLinkFile, 'utf8')).toContain(
          '/sbom/test-scan',
        )
        expect(JSON.parse(await readFile(sbomFile, 'utf8'))).toEqual({
          bomFormat: 'CycloneDX',
        })
        expect(process.exitCode).toBe(1)
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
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

    it('sends a configured notification only when scan creation supplies report context', async () => {
      vi.stubEnv(
        'SOCKET_SLACK_CONFIG_JSON',
        JSON.stringify({ url: 'https://hooks.example.invalid/secret' }),
      )
      const post = mockApiFetch
        .mockReset()
        .mockResolvedValue({ ok: true, status: 200 })

      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getUnhealthyReport(),
      })

      await outputScanReport(
        {
          ok: true,
          data: {
            scan: [
              {
                type: 'npm',
                name: 'left-pad',
                version: '1.0.0',
                alerts: [
                  {
                    action: 'error',
                    type: 'cve',
                    severity: 'high',
                    props: { ghsaId: 'GHSA-1234' },
                  },
                ],
              },
            ],
          },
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
          notificationContext: { repository: 'api', branch: 'feature/fix' },
        },
      )

      expect(post).toHaveBeenCalledOnce()
      const body = JSON.stringify(post.mock.calls[0]?.[1]?.body)
      expect(body).toContain('api')
      expect(body).toContain('feature/fix')
      expect(body).toContain('GHSA-1234')
    })

    it('keeps an unhealthy scan failing when Jira delivery fails', async () => {
      vi.stubEnv('SOCKET_JIRA_ENABLED', 'true')
      vi.stubEnv('SOCKET_SLACK_CONFIG_JSON', '')
      vi.stubEnv(
        'SOCKET_JIRA_CONFIG_JSON',
        JSON.stringify({
          url: 'https://example.atlassian.net',
          email: 'bot@example.com',
          api_token: 'secret',
          project: 'SEC',
        }),
      )
      const lookup = mockApiFetch
        .mockReset()
        .mockRejectedValueOnce(new Error('request failed'))
      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getUnhealthyReport(),
      })

      await outputScanReport(
        {
          ok: true,
          data: {
            scan: [
              {
                type: 'npm',
                name: 'left-pad',
                version: '1.0.0',
                alerts: [
                  {
                    action: 'error',
                    type: 'cve',
                    severity: 'high',
                    props: { ghsaId: 'GHSA-1234' },
                  },
                ],
              },
            ],
          },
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
          notificationContext: { repository: 'api', branch: 'feature/fix' },
        },
      )

      expect(lookup).toHaveBeenCalledOnce()
      expect(lookup.mock.calls[0]?.[0]).toContain('/rest/api/3/search/jql?')
      expect(process.exitCode).toBe(1)
    })

    it('reports an incomplete diff while preserving a blocking full scan', async () => {
      const folder = await mkdtemp(join(tmpdir(), 'socket-incomplete-'))
      const jsonFile = join(folder, 'report.json')
      const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
      try {
        mockGenerateReport.mockReturnValue({
          ok: true,
          data: getUnhealthyReport(),
        })
        await outputScanReport(
          { ok: true, data: { scan: [] } },
          {
            orgSlug: 'test-org',
            scanId: 'test-scan',
            includeLicensePolicy: false,
            outputKind: 'json',
            filepath: '-',
            fold: 'none',
            reportLevel: 'error',
            short: false,
            companionPaths: { jsonFile },
            incompleteDiffContext: {
              repo: 'example/project',
              newScan: { id: 'head', url: null },
            },
          },
        )
        expect(log).toHaveBeenCalledTimes(1)
        expect(JSON.parse(await readFile(jsonFile, 'utf8'))).toEqual(
          JSON.parse(String(log.mock.calls[0]?.[0])),
        )
        expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
          ok: true,
          data: expect.objectContaining({ healthy: false }),
          new_scan_id: 'head',
          comparison_status: 'incomplete',
          decision: 'unknown',
          repo: 'example/project',
        })
        expect(process.exitCode).toBe(1)
      } finally {
        log.mockRestore()
        await rm(folder, { recursive: true, force: true })
      }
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

    it('reports full-scan findings without failing the build in report-only mode', async () => {
      setCiExitCodePolicy({ disableBlocking: false })
      mockGenerateReport.mockReturnValue({
        ok: true,
        data: getUnhealthyReport(),
      })

      const outcome = await outputScanReport(
        { ok: true, data: { scan: [] } },
        {
          orgSlug: 'test-org',
          scanId: 'test-scan',
          includeLicensePolicy: false,
          outputKind: 'json',
          filepath: '-',
          fold: 'none',
          reportLevel: 'error',
          reportOnly: true,
          short: false,
        },
      )

      expect(outcome).toEqual({
        blocking: true,
        reportUrl: expect.stringMatching(/\/test-org\/sbom\/test-scan$/u),
      })
      expect(process.exitCode ?? 0).toBe(0)
      expect(mockGenerateReport).toHaveBeenCalledOnce()
    })

    it.each([false, true])(
      'remaps API failures to the configured code (report-only=%s)',
      async reportOnly => {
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
            reportOnly,
            short: false,
          },
        )

        expect(process.exitCode).toBe(42)
      },
    )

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

  describe('output formats', () => {
    const config = reportConfig

    beforeEach(() => {
      mockGenerateReport.mockReturnValue({ ok: true, data: getHealthyReport() })
    })

    it('prints a short healthy text report as OK', async () => {
      const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)

      await outputScanReport(
        { ok: true, data: { scan: [] } },
        config({ short: true }),
      )

      expect(log).toHaveBeenCalledWith('OK')
      log.mockRestore()
    })

    it('prints a short report in markdown form', async () => {
      const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)

      await outputScanReport(
        { ok: true, data: { scan: [] } },
        config({ outputKind: 'markdown', short: true }),
      )

      expect(log).toHaveBeenCalledWith('healthy = true')
      log.mockRestore()
    })

    it('writes JSON output to the requested file', async () => {
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined)
      const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)

      await outputScanReport(
        { ok: true, data: { scan: [] } },
        config({ filepath: '/tmp/report.json' }),
      )

      expect(writeFile).toHaveBeenCalledWith(
        '/tmp/report.json',
        expect.stringContaining('"healthy": true'),
      )
      expect(log).toHaveBeenCalledWith(
        'Writing json report to',
        '/tmp/report.json',
      )
      writeFile.mockRestore()
      log.mockRestore()
    })

    it('writes markdown output when the filepath has a markdown extension', async () => {
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined)
      const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)

      await outputScanReport(
        { ok: true, data: { scan: [] } },
        config({ filepath: '/tmp/report.md' }),
      )

      expect(writeFile).toHaveBeenCalledWith(
        '/tmp/report.md',
        expect.stringContaining('# Scan Policy Report'),
      )
      expect(log).toHaveBeenCalledWith(
        'Writing markdown report to',
        '/tmp/report.md',
      )
      writeFile.mockRestore()
      log.mockRestore()
    })

    it('prints a full plain-text report when no file format is selected', async () => {
      const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)

      await outputScanReport({ ok: true, data: { scan: [] } }, config())

      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('Socket scan policy report'),
      )
      log.mockRestore()
    })

    it('uses the JSON extension for text output file paths', async () => {
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined)

      await outputScanReport(
        { ok: true, data: { scan: [] } },
        config({ filepath: '/tmp/report.json' }),
      )

      expect(writeFile).toHaveBeenCalledWith(
        '/tmp/report.json',
        expect.stringContaining('"alerts"'),
      )
      writeFile.mockRestore()
    })

    it('reports failures from report generation', async () => {
      const fail = vi.spyOn(logger, 'fail').mockImplementation(() => logger)
      mockGenerateReport.mockReturnValue({
        ok: false,
        message: 'Report generation failed',
        code: 23,
      })

      await outputScanReport({ ok: true, data: { scan: [] } }, config())

      expect(process.exitCode).toBe(23)
      expect(fail).toHaveBeenCalledWith(
        expect.stringContaining('Report generation failed'),
      )
      fail.mockRestore()
      process.exitCode = undefined
    })

    it('reports API errors through the failure logger for text output', async () => {
      const fail = vi.spyOn(logger, 'fail').mockImplementation(() => logger)

      await outputScanReport(
        { ok: false, message: 'API unavailable' },
        config(),
      )

      expect(fail).toHaveBeenCalledWith(
        expect.stringContaining('API unavailable'),
      )
      fail.mockRestore()
      process.exitCode = undefined
    })

    it('serializes report-generation failures when JSON output is requested', async () => {
      const log = vi.spyOn(logger, 'log').mockImplementation(() => logger)
      mockGenerateReport.mockReturnValue({
        ok: false,
        message: 'Report generation failed',
        code: 23,
      })

      await outputScanReport(
        { ok: true, data: { scan: [] } },
        config({ outputKind: 'json' }),
      )

      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('"message": "Report generation failed"'),
      )
      log.mockRestore()
      process.exitCode = undefined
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

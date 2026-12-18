import { getMissingDiffFields } from './diff-scan-verdict.mts'
import { availableDiffAlerts } from './python-diff-json.mts'
import { createSarifReport } from './sarif.mts'

import type { DiffScanData } from './fetch-diff-scan.mts'
import type { PythonCompatibleAlert } from './python-diff-json.mts'
import type { SarifResultInput } from './sarif.mts'

/** Select and convert the findings used by the Python CLI's diff SARIF mode. */
export function createDiffScanSarif(
  diffScan: DiffScanData['diff_scan'] | undefined,
  strictBlocking: boolean,
  incomplete = getMissingDiffFields(diffScan),
  includeAlert?: ((alert: PythonCompatibleAlert) => boolean) | undefined,
) {
  const alerts = diffScan
    ? availableDiffAlerts(diffScan, strictBlocking, 'alert')
    : []
  return createSarifReport(
    (includeAlert ? alerts.filter(includeAlert) : alerts).flatMap(alert => {
      const finding: SarifResultInput = {
        ruleId: [
          alert.pkg_type,
          alert.pkg_name,
          alert.pkg_version,
          alert.pkg_id,
          alert.purl,
          alert.type,
          alert.key,
          alert.props['ghsaId'],
          alert.props['cveId'],
        ]
          .flatMap(value =>
            typeof value === 'string'
              ? [value]
              : Array.isArray(value)
                ? value.filter(
                    (item): item is string => typeof item === 'string',
                  )
                : [],
          )
          .join(':'),
        title: alert.title ?? alert.type,
        message:
          alert.description ?? alert.suggestion ?? alert.title ?? alert.type,
        severity: alert.severity,
        packageName: alert.pkg_name,
        packageVersion: alert.pkg_version,
        packageType: alert.pkg_type,
        packageUrl: alert.url,
        properties: {
          purl: alert.purl ? `pkg:${alert.purl}` : null,
          alertKey: alert.key,
          alertType: alert.type,
        },
      }
      // Code scanning annotates only the first location of each result. Emit a
      // result per distinct manifest location while sharing the rule metadata.
      const locations = new Map<string, SarifResultInput>()
      for (const { end, file, start } of alert.manifest_files) {
        if (file) {
          locations.set(JSON.stringify([file, start, end]), {
            ...finding,
            location: file,
            startLine: start,
            endLine: end,
          })
        }
      }
      return locations.size
        ? [...locations.values()]
        : [
            {
              ...finding,
              location: alert.file,
              startLine: alert.start,
              endLine: alert.end,
            },
          ]
    }),
    incomplete.length
      ? `Incomplete scan comparison: ${incomplete.join(', ')}`
      : undefined,
  )
}

/** Input needed to render a Socket finding as a SARIF result. */
export type SarifResultInput = {
  ruleId: string
  title: string
  message: string
  severity?: string | null | undefined
  packageName?: string | null | undefined
  packageVersion?: string | null | undefined
  packageType?: string | null | undefined
  packageUrl?: string | null | undefined
  location?: string | null | undefined
  startLine?: number | null | undefined
  endLine?: number | null | undefined
  properties?: Record<string, unknown> | undefined
}

type SarifLevel = 'error' | 'warning' | 'note'

const severityLevels = new Map<string, SarifLevel>([
  ['critical', 'error'],
  ['high', 'error'],
  ['error', 'error'],
  ['middle', 'warning'],
  ['medium', 'warning'],
  ['moderate', 'warning'],
  ['warning', 'warning'],
])

function artifactUri(uri: string): string {
  const normalized = uri.replaceAll('\\', '/')
  if (/^(?:[a-z][a-z\d+.-]*:\/\/|pkg:|file:)/iu.test(normalized)) {
    return normalized
  }
  const segments = normalized.split('/')
  if (/^[a-z]:$/iu.test(segments[0]!) && segments.length > 1) {
    // A drive letter in a bare URI would be parsed as a scheme.
    return `file:///${segments[0]}/${segments.slice(1).map(encodeURIComponent).join('/')}`
  }
  return segments.map(encodeURIComponent).join('/')
}

/** Build a deterministic SARIF 2.1.0 document from Socket findings. */
export function createSarifReport(
  results: readonly SarifResultInput[],
  incompleteReason?: string,
) {
  const rules = new Map<
    string,
    {
      id: string
      name: string
      shortDescription: { text: string }
      defaultConfiguration: { level: SarifLevel }
    }
  >()
  const sarifResults = results.map(result => {
    const level =
      severityLevels.get(result.severity?.toLowerCase() ?? '') ?? 'note'
    if (!rules.has(result.ruleId)) {
      rules.set(result.ruleId, {
        id: result.ruleId,
        name: result.title || result.ruleId,
        shortDescription: { text: result.title || result.ruleId },
        defaultConfiguration: { level },
      })
    }
    const locations = result.location
      ? [
          {
            physicalLocation: {
              artifactLocation: { uri: artifactUri(result.location) },
              ...(result.startLine &&
              Number.isSafeInteger(result.startLine) &&
              result.startLine > 0
                ? {
                    region: {
                      startLine: result.startLine,
                      ...(result.endLine &&
                      Number.isSafeInteger(result.endLine) &&
                      result.endLine >= result.startLine
                        ? { endLine: result.endLine }
                        : {}),
                    },
                  }
                : {}),
            },
          },
        ]
      : []
    return {
      ruleId: result.ruleId,
      level,
      message: { text: result.message || result.title || result.ruleId },
      ...(locations.length ? { locations } : {}),
      ...(result.packageName ||
      result.packageVersion ||
      result.packageUrl ||
      result.properties
        ? {
            properties: {
              ...(result.packageName
                ? { packageName: result.packageName }
                : {}),
              ...(result.packageVersion
                ? { packageVersion: result.packageVersion }
                : {}),
              ...(result.packageType
                ? { packageType: result.packageType }
                : {}),
              ...(result.packageUrl ? { socketUrl: result.packageUrl } : {}),
              ...result.properties,
            },
          }
        : {}),
    }
  })
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'Socket Security',
            informationUri: 'https://socket.dev',
            rules: [...rules.values()],
          },
        },
        results: sarifResults,
        ...(incompleteReason
          ? {
              invocations: [
                {
                  executionSuccessful: false,
                  toolExecutionNotifications: [
                    { level: 'warning', message: { text: incompleteReason } },
                  ],
                },
              ],
            }
          : {}),
      },
    ],
  }
}

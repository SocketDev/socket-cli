// OpenTUI lives outside the editor's TypeScript project and requires Node FFI.
export function buildReportPreviews(
  fixture?: {
    org: string
    audits: readonly object[]
    threats: readonly object[]
    analytics: readonly object[]
  },
  wide?: readonly [columns: number, rows: number],
): Promise<Array<{ name: string; title: string; html: string }>>

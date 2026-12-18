// OpenTUI lives outside the editor's TypeScript project and requires Node FFI.
export function buildReportPreviews(): Promise<
  Array<{ name: string; title: string; html: string }>
>

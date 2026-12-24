import { parseUrl } from '../../utils/url.mts'

export function reportUrl(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\//iu.test(value) ||
    /[\s<>\\\p{Cc}]/u.test(value)
  ) {
    return null
  }
  const url = parseUrl(value)
  return url && !url.username && !url.password ? value : null
}

export function reportLink(label: string, value: unknown): string {
  const url = reportUrl(value)
  const text = label.replaceAll(/[[\]\\]/gu, '\\$&')
  if (!url) {
    return text
  }
  return `[${text}](${url.replaceAll('(', '%28').replaceAll(')', '%29')})`
}

export function scanIdFromInput(value: string): string {
  if (!value.includes('://')) {
    return value
  }
  // Never log a pasted URL or send its query as a scan ID.
  const url = reportUrl(value) && parseUrl(value)
  return url
    ? (/^\/dashboard\/org\/[^/]+\/sbom\/([^/]+)\/?$/u.exec(url.pathname)?.[1] ??
        '')
    : ''
}

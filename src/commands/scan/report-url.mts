import { parseUrl } from '../../utils/url.mts'

export function reportUrl(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\//iu.test(value) ||
    /[\s<>\\\p{Cc}\p{Cf}]/u.test(value) ||
    /^https?:\/\/[^/?#]*@/iu.test(value)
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
  const segment =
    url &&
    /^\/dashboard\/org\/[^/]+\/sbom\/([^/]+)(?:\/|$)/u.exec(url.pathname)?.[1]
  if (!segment) {
    return ''
  }
  try {
    const id = decodeURIComponent(segment)
    return /^[\w-]+$/u.test(id) ? id : ''
  } catch {
    return ''
  }
}

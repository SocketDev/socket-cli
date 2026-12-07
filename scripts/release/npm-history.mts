const REGISTRY_URL = 'https://registry.npmjs.org'

export class ReleaseRegistryError extends Error {
  readonly code: string
  readonly status: number | undefined

  constructor(
    code: string,
    location: string,
    observed: string,
    status?: number,
  ) {
    super(
      '[release] could not confirm registry availability.\n' +
        `  Where: ${location}.\n` +
        `  Saw: ${observed}; wanted a valid registry response or HTTP 404.\n` +
        '  Fix: resolve registry access or choose an unpublished version before releasing.',
    )
    this.code = code
    this.status = status
  }
}

export async function readRegistryDocument(
  name: string,
  version: string | undefined,
  fetcher: typeof fetch,
): Promise<Record<string, unknown> | undefined> {
  const url = `${REGISTRY_URL}/${encodeURIComponent(name)}${version ? `/${encodeURIComponent(version)}` : ''}`
  let response: Response
  try {
    response = await fetcher(url, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new ReleaseRegistryError(
      'REGISTRY_REQUEST_FAILED',
      url,
      'a failed request',
    )
  }
  if (response.status === 404) {
    return undefined
  }
  if (response.status !== 200) {
    throw new ReleaseRegistryError(
      'REGISTRY_HTTP_ERROR',
      url,
      `HTTP ${response.status}`,
      response.status,
    )
  }
  let document: unknown
  try {
    document = await response.json()
  } catch {
    throw new ReleaseRegistryError(
      'REGISTRY_INVALID_RESPONSE',
      url,
      'invalid JSON',
      response.status,
    )
  }
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new ReleaseRegistryError(
      'REGISTRY_INVALID_RESPONSE',
      url,
      'a malformed document',
      response.status,
    )
  }
  return document as Record<string, unknown>
}

export async function readPublishedVersions(
  name: string,
  fetcher: typeof fetch = fetch,
): Promise<string[]> {
  const document = await readRegistryDocument(name, undefined, fetcher)
  if (!document) {
    return []
  }
  const versions = document['versions']
  if (!versions || typeof versions !== 'object' || Array.isArray(versions)) {
    throw new ReleaseRegistryError(
      'REGISTRY_INVALID_RESPONSE',
      name,
      'a missing or invalid versions map',
      200,
    )
  }
  return Object.keys(versions)
}

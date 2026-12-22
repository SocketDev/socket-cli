const maxDepth = 12
const maxFields = 1000
const hidden = '[REDACTED]'

// Match sktsec_ tokens and legacy keys in UUID or 32-digit hex form.
// Word boundaries around the legacy forms keep longer hashes intact.
const socketToken =
  /sktsec_[\w-]*|\b(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[a-f0-9]{32})\b/gi
// Look for token prefixes from GitHub, GitLab, Slack, and npm.
// The npm form also requires at least 36 letters or digits after npm_.
const providerToken =
  /(?:gh[pousr]_|github_pat_|glpat-|xox[aboprs]-)[\w-]+|npm_[a-z0-9]{36,}/gi
// Match the Bearer scheme and its value, including optional trailing = padding.
// Only spaces and tabs may separate the scheme from the token.
const bearerToken = /\bBearer[ \t]+[\w.~+/-]+=*/gi

export function scrubText(input: string): string {
  return input
    .replace(bearerToken, hidden)
    .replace(providerToken, hidden)
    .replace(socketToken, hidden)
}

// Match the field name even if its value has no recognizable prefix.
const privateFields = new Set([
  'accesstoken',
  'apikey',
  'apitoken',
  'authorization',
  'authtoken',
  'clientsecret',
  'cookie',
  'cookies',
  'githubtoken',
  'jiraapitoken',
  'jiratoken',
  'npmtoken',
  'password',
  'proxyauthorization',
  'refreshtoken',
  'setcookie',
  'socketapitoken',
  'socketcliapitoken',
  'sockettoken',
  'token',
])

export function scrubData(
  data: Record<string, unknown>,
): Record<string, unknown> {
  // Limit both depth and total work, even when many paths share a subtree.
  const ancestors = new Set<object>([data])
  let remaining = maxFields
  function visit(value: unknown): unknown {
    if (typeof value === 'string') {
      return scrubText(value)
    }
    if (!value || typeof value !== 'object') {
      return typeof value === 'function' || typeof value === 'bigint'
        ? hidden
        : value
    }
    if (ancestors.size >= maxDepth || ancestors.has(value)) {
      return hidden
    }
    ancestors.add(value)
    let result
    if (Array.isArray(value)) {
      const { length } = value
      remaining -= length
      result =
        remaining < 0
          ? hidden
          : Array.from({ length }, (_, index) => ownValue(value, index))
    } else {
      result = fields(value)
    }
    ancestors.delete(value)
    return result
  }
  // Read data properties without calling getters or taking inherited values.
  function ownValue(obj: object, key: string | number): unknown {
    const property = Object.getOwnPropertyDescriptor(obj, key)
    if (!property) {
      return undefined
    }
    return Object.hasOwn(property, 'value') ? visit(property.value) : hidden
  }

  function fields(obj: object): Record<string, unknown> {
    const entries = []
    for (const key of Object.keys(obj)) {
      if (remaining <= 0) {
        break
      }
      remaining -= 1
      const name = key.replace(/[-_]/g, '').toLowerCase()
      const value = privateFields.has(name) ? hidden : ownValue(obj, key)
      entries.push([scrubText(key), value])
    }
    return Object.fromEntries(entries)
  }
  return fields(data)
}

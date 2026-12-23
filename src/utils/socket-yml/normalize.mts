import { isRecord } from '../objects.mts'

const legacyFlags = [
  'enabled',
  'projectReportsEnabled',
  'pullRequestAlertsEnabled',
]
const appFlags = [
  ...legacyFlags,
  'dependencyOverviewEnabled',
  'authenticatedProjectReports',
]

function scalar(value: unknown): unknown {
  return Array.isArray(value) && value.length === 1 ? value[0] : value
}

// Preserve the old parser's scalar conversions. Leave other values in place
// so the validator can report the field that contains them.
function flag(value: unknown, nullable: boolean): unknown {
  if (nullable && value === null) {
    return null
  }
  const single = scalar(value)
  if (nullable && single === '') {
    return null
  }
  // For nullable flags the old parser treated [false] as null and rejected [true].
  if (nullable && Array.isArray(value) && typeof single === 'boolean') {
    return single ? value : null
  }
  if (single === 'true' || single === 1) {
    return true
  }
  if (single === 'false' || single === 0 || single === null) {
    return false
  }
  return single
}

function strings(value: unknown): unknown {
  if (isRecord(value)) {
    return value
  }
  const list = Array.isArray(value) ? value : [value]
  return list.map(item => {
    const single = scalar(item)
    if (single === null) {
      return ''
    }
    return typeof single === 'object' ? item : String(single)
  })
}

function rules(map: unknown, dropInvalid: boolean) {
  if (!isRecord(map)) {
    return
  }
  for (const key of Object.keys(map)) {
    const value = flag(map[key], false)
    if (dropInvalid && typeof value !== 'boolean') {
      delete map[key]
    } else {
      map[key] = value
    }
  }
}

function keep(data: Record<string, unknown>, fields: readonly string[]) {
  for (const key of Object.keys(data)) {
    if (!fields.includes(key)) {
      delete data[key]
    }
  }
}

export function normalizeV1(data: Record<string, unknown>) {
  if (data['ignore'] != null) {
    data['ignore'] = strings(data['ignore'])
  }
  const issues = scalar(data['issues'])
  if (issues === 0 || issues === false || issues === '') {
    data['issues'] = null
  }
  rules(data['issues'], false)
  for (const key of [...legacyFlags, 'beta']) {
    data[key] = data[key] === undefined ? true : flag(data[key], true)
  }
}

export function normalizeV2(data: Record<string, unknown>) {
  keep(data, ['version', 'projectIgnorePaths', 'issueRules', 'githubApp'])
  const version = scalar(data['version'])
  if (version === null || (typeof version !== 'object' && version !== '')) {
    const number = Number(version)
    if (Number.isInteger(number)) {
      data['version'] = number
    }
  }
  data['projectIgnorePaths'] =
    data['projectIgnorePaths'] === undefined
      ? []
      : strings(data['projectIgnorePaths'])
  if (data['issueRules'] === undefined) {
    data['issueRules'] = {}
  }
  rules(data['issueRules'], true)
  if (data['githubApp'] === undefined) {
    data['githubApp'] = {}
  }
  const app = data['githubApp']
  if (!isRecord(app)) {
    return
  }
  keep(app, [...appFlags, 'ignoreUsers'])
  if (app['ignoreUsers'] != null) {
    app['ignoreUsers'] = strings(app['ignoreUsers'])
  }
  for (const key of appFlags) {
    if (Object.hasOwn(app, key)) {
      app[key] = flag(app[key], true)
    }
  }
}

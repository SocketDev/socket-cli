'use strict'

const UNDEFINED_TOKEN = {}

const { isArray } = Array
const { hasOwn } = Object

let dataCache
function getData() {
  if (dataCache === undefined) {
    dataCache = require('./core.json')
  }
  return dataCache
}

let defaultNodeVersionCache = UNDEFINED_TOKEN
function getDefaultNodeVersion() {
  if (defaultNodeVersionCache === UNDEFINED_TOKEN) {
    defaultNodeVersionCache = (
      typeof process === 'object' && process !== null ? process : undefined
    )?.versions?.node
  }
  return defaultNodeVersionCache
}

function matchesRange(nodeVersion, range) {
  const specifiers = range.split(/ ?&& ?/)
  for (let i = 0, { length } = specifiers; i < length; i += 1) {
    if (!specifierIncluded(nodeVersion, specifiers[i])) {
      return false
    }
  }
  return true
}

function specifierIncluded(nodeVersion, specifier) {
  const nodeVerParts = nodeVersion.split('.')
  const [op, version = ''] = specifier.split(' ')
  const specVerParts = version.split('.')

  for (let i = 0; i < 3; i += 1) {
    const cur = Number.parseInt(nodeVerParts[i] || 0, 10)
    const ver = Number.parseInt(specVerParts[i] || 0, 10)
    if (cur === ver) {
      continue
    }
    return op === '<' ? cur < ver : op === '>=' && cur > ver
  }
  return op === '>='
}

function versionIncluded(nodeVersion, specifierValue) {
  if (typeof specifierValue === 'boolean') {
    return specifierValue
  }
  if (isArray(specifierValue)) {
    for (let i = 0, { length } = specifierValue; i < length; i += 1) {
      if (matchesRange(nodeVersion, specifierValue[i])) {
        return true
      }
    }
    return false
  }
  return matchesRange(nodeVersion, specifierValue)
}

module.exports = function isCore(moduleName, maybeNodeVersion) {
  let nodeVersion
  if (typeof maybeNodeVersion === 'string') {
    nodeVersion = maybeNodeVersion
  } else if (
    maybeNodeVersion === undefined ||
    // Detect if used as a callback in something like Array#map.
    (typeof maybeNodeVersion === 'number' && arguments.length === 3)
  ) {
    nodeVersion = getDefaultNodeVersion()
  } else {
    throw new TypeError('Unable to determine current node version')
  }
  const data = getData()
  return (
    hasOwn(data, moduleName) && versionIncluded(nodeVersion, data[moduleName])
  )
}

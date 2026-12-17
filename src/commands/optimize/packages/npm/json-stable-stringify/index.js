'use strict'

/**
 * Socket.dev json-stable-stringify implementation.
 *
 * Serializes by emitting JSON text directly in one pass for every option
 * shape (cmp, replacer, space, cycles, collapseEmpty). Direct emission keeps
 * spec-faithful semantics that a rebuild-and-restringify strategy cannot:
 * toJSON() is honored, an own `__proto__` key survives, and sorted key order
 * holds for integer-like keys that plain objects would re-order on
 * enumeration. The featureless path switches to an explicit stack for deep
 * inputs without restarting serialization.
 */

const { isArray: ArrayIsArray } = Array
const MAX_RECURSIVE_DEPTH = 256
const { keys: ObjectKeys } = Object
const { stringify: JSONStringify } = JSON

const JSONIsRawJSON =
  typeof JSON.isRawJSON === 'function' ? JSON.isRawJSON : undefined

// Feature-detected so shipped code never hard-references an ES2023+ array
// method on runtimes that lack it.
const SORT_METHOD =
  typeof Array.prototype.toSorted === 'function' ? 'toSorted' : 'sort'

// JSON.rawJSON values carry pre-serialized text that JSON.stringify emits
// verbatim; traversal must pass them through untouched rather than recurse into
// them as plain objects, which would drop the raw text.
function isRawJSON(value) {
  return JSONIsRawJSON !== undefined && JSONIsRawJSON(value)
}

function resolveToJSON(value) {
  if (
    value !== null &&
    typeof value === 'object' &&
    typeof value.toJSON === 'function'
  ) {
    return value.toJSON()
  }
  return value
}

function isUnrepresentable(value) {
  return (
    value === undefined ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  )
}

// Read one child at a time, in the same order as the option-aware serializer.
function stringifyIterativeStable(value, inPath) {
  const out = []
  const stack = []
  for (;;) {
    if (value === null || typeof value !== 'object' || isRawJSON(value)) {
      out.push(JSONStringify(value))
    } else {
      if (inPath.has(value)) {
        throw new TypeError('Converting circular structure to JSON')
      }
      const keys = ArrayIsArray(value)
        ? undefined
        : ObjectKeys(value)[SORT_METHOD]()
      out.push(keys ? '{' : '[')
      inPath.add(value)
      stack.push({
        __proto__: null,
        emitted: false,
        index: 0,
        keys,
        length: keys ? keys.length : value.length,
        value,
      })
    }

    let hasNext = false
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      const { keys } = frame
      while (frame.index < frame.length) {
        const key = keys ? keys[frame.index] : frame.index
        frame.index += 1
        value = resolveToJSON(frame.value[key])
        if (isUnrepresentable(value)) {
          if (keys) {
            continue
          }
          // Unrepresentable array elements become null.
          // oxlint-disable-next-line socket/prefer-undefined-over-null -- JSON null preserves array positions.
          value = null
        }
        if (frame.emitted) {
          out.push(',')
        }
        if (keys) {
          out.push(JSONStringify(key), ':')
        }
        frame.emitted = true
        hasNext = true
        break
      }
      if (hasNext) {
        break
      }
      out.push(keys ? '}' : ']')
      inPath.delete(frame.value)
      stack.pop()
    }
    if (!hasNext) {
      return out.join('')
    }
  }
}

function stringifyScalar(val) {
  if (val === null) {
    return 'null'
  }
  // JSON.stringify has no representation for undefined, functions, or
  // symbols. Returning undefined lets the caller omit the object key or
  // substitute null for the array element, matching native behavior.
  if (val === undefined) {
    return undefined
  }

  const valType = typeof val

  if (valType === 'boolean') {
    return val ? 'true' : 'false'
  }
  if (valType === 'bigint' || valType === 'number' || valType === 'string') {
    return JSONStringify(val)
  }
  if (valType === 'function' || valType === 'symbol') {
    return undefined
  }

  if (valType !== 'object') {
    return JSONStringify(val)
  }
}

/**
 * Direct-text serializer used by every option shape. `space` is '' for
 * compact output.
 */
function stringifyStable(value, space, opts, allowDeep) {
  opts = { __proto__: null, ...opts }
  const seen = new Set()
  const hasSpace = space !== ''
  const colon = hasSpace ? ': ' : ':'
  let depth = 0

  function stringify(holder, key, val, indent, childIndent) {
    val = resolveToJSON(val)

    if (opts.replacer) {
      val = opts.replacer.call(holder, key, val)
    }

    if (val === null || typeof val !== 'object') {
      return stringifyScalar(val)
    }

    if (isRawJSON(val)) {
      return JSONStringify(val)
    }

    if (allowDeep && depth === MAX_RECURSIVE_DEPTH) {
      return stringifyIterativeStable(val, seen)
    }

    // Cycle check
    if (seen.has(val)) {
      if (opts.cycles) {
        return '"__cycle__"'
      }
      throw new TypeError('Converting circular structure to JSON')
    }

    depth += 1
    const result = ArrayIsArray(val)
      ? stringifyArray(val, indent, childIndent)
      : stringifyObject(val, indent, childIndent)
    depth -= 1
    return result
  }

  function stringifyArray(val, indent, childIndent) {
    const { length } = val
    if (length === 0) {
      return hasSpace && !opts.collapseEmpty ? `[\n${indent}]` : '[]'
    }

    seen.add(val)
    const joiner = hasSpace ? `,\n${childIndent}` : ','
    const nextIndent = childIndent + space
    let result = hasSpace ? `[\n${childIndent}` : '['

    for (let i = 0, j = 0; i < length; i += 1) {
      const v = stringify(val, String(i), val[i], childIndent, nextIndent)
      // An array element with no JSON representation serializes as null.
      result = `${result}${j ? joiner : ''}${v === undefined ? 'null' : v}`
      j = 1
    }

    seen.delete(val)
    return hasSpace ? `${result}\n${indent}]` : `${result}]`
  }

  function stringifyObject(val, indent, childIndent) {
    // Object - sort keys and emit in exactly that order.
    const keys = ObjectKeys(val)
    const { length } = keys

    if (length === 0) {
      return hasSpace && !opts.collapseEmpty ? `{\n${indent}}` : '{}'
    }

    let sortedKeys
    if (opts.cmp) {
      const cmp = opts.cmp
      const get = cmp.length > 2 ? k => val[k] : undefined
      const helper = get ? { __proto__: null, get } : undefined
      sortedKeys = keys[SORT_METHOD]((a, b) =>
        cmp({ key: a, value: val[a] }, { key: b, value: val[b] }, helper),
      )
    } else {
      sortedKeys = keys[SORT_METHOD]()
    }

    seen.add(val)
    const joiner = hasSpace ? `,\n${childIndent}` : ','
    const nextIndent = childIndent + space
    let body = ''

    for (let i = 0, j = 0; i < length; i += 1) {
      const k = sortedKeys[i]
      const v = stringify(val, k, val[k], childIndent, nextIndent)

      // Omit keys whose value has no JSON representation.
      if (v === undefined) {
        continue
      }

      body = `${body}${j ? joiner : ''}${JSONStringify(k)}${colon}${v}`
      j = 1
    }

    seen.delete(val)

    // Every key was omitted, so the object renders the same as one with no
    // own keys at all.
    if (body === '') {
      return hasSpace && !opts.collapseEmpty ? `{\n${indent}}` : '{}'
    }

    return hasSpace ? `{\n${childIndent}${body}\n${indent}}` : `{${body}}`
  }

  return stringify({ '': value }, '', value, '', space)
}

/**
 * Main stableStringify function with full feature support.
 */
module.exports = function stableStringify(value, opts) {
  // Normalize options
  let options

  if (typeof opts === 'function') {
    // Legacy API: comparator function as second argument
    options = { __proto__: null, cmp: opts }
  } else if (opts) {
    options = { __proto__: null, ...opts }
  } else {
    options = { __proto__: null }
  }

  // Validate options
  if (
    options.collapseEmpty !== undefined &&
    typeof options.collapseEmpty !== 'boolean'
  ) {
    throw new TypeError('`collapseEmpty` must be a boolean, if provided')
  }

  const noFeatures =
    !opts || (typeof opts !== 'function' && ObjectKeys(opts).length === 0)

  const space =
    typeof options.space === 'number'
      ? ' '.repeat(options.space)
      : typeof options.space === 'string'
        ? options.space
        : ''

  return stringifyStable(value, space, options, noFeatures)
}

// Currently in sync with Node.js lib/internal/errors.js
// https://github.com/nodejs/node/commit/3b044962c48fe313905877a96b5d0894a5404f6f

/* eslint node-core/documented-errors: "error" */
/* eslint node-core/alphabetize-errors: "error" */
/* eslint node-core/prefer-util-format-errors: "error" */

'use strict'

// The whole point behind this internal module is to allow Node.js to no
// longer be forced to treat every error message change as a semver-major
// change. The NodeError classes here all expose a `code` property whose
// value statically and permanently identifies the error. While the error
// message may change, the code should not.
const codes = {}

// Lazy loaded
let assert
let util
function createErrorType(code, message, Base) {
  class NodeError extends Base {
    constructor(...args) {
      super(typeof message === 'string' ? message : message(...args))
      this.code = code
    }
  }
  codes[code] = NodeError
}

// https://github.com/nodejs/node/blob/v10.8.0/lib/internal/errors.js
function oneOf(expected, thing) {
  if (Array.isArray(expected)) {
    const len = expected.length
    expected = expected.map(function (i) {
      return String(i)
    })
    if (len > 2) {
      return (
        'one of '
          .concat(thing, ' ')
          .concat(expected.slice(0, len - 1).join(', '), ', or ') +
        expected[len - 1]
      )
    } else if (len === 2) {
      return 'one of '
        .concat(thing, ' ')
        .concat(expected[0], ' or ')
        .concat(expected[1])
    } else {
      return 'of '.concat(thing, ' ').concat(expected[0])
    }
  } else {
    return 'of '.concat(thing, ' ').concat(String(expected))
  }
}

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/startsWith
function startsWith(str, search, pos) {
  return str.substr(!pos || pos < 0 ? 0 : +pos, search.length) === search
}

// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/endsWith
function endsWith(str, search, this_len) {
  if (this_len === undefined || this_len > str.length) {
    this_len = str.length
  }
  return str.substring(this_len - search.length, this_len) === search
}

createErrorType(
  'ERR_AMBIGUOUS_ARGUMENT',
  'The "%s" argument is ambiguous. %s',
  TypeError,
)
createErrorType(
  'ERR_INVALID_ARG_TYPE',
  function (name, expected, actual) {
    if (assert === undefined) {
      assert = require('../assert')
    }
    assert(typeof name === 'string', "'name' must be a string")

    // determiner: 'must be' or 'must not be'
    let determiner
    if (typeof expected === 'string' && startsWith(expected, 'not ')) {
      determiner = 'must not be'
      expected = expected.replace(/^not /, '')
    } else {
      determiner = 'must be'
    }
    let msg
    if (endsWith(name, ' argument')) {
      // For cases like 'first argument'
      msg = 'The '
        .concat(name, ' ')
        .concat(determiner, ' ')
        .concat(oneOf(expected, 'type'))
    } else {
      const type = name.includes('.') ? 'property' : 'argument'
      msg = 'The "'
        .concat(name, '" ')
        .concat(type, ' ')
        .concat(determiner, ' ')
        .concat(oneOf(expected, 'type'))
    }

    msg += '. Received type '.concat(typeof actual)
    return msg
  },
  TypeError,
)
createErrorType(
  'ERR_INVALID_ARG_VALUE',
  function (name, value) {
    const reason =
      arguments.length > 2 && arguments[2] !== undefined
        ? arguments[2]
        : 'is invalid'
    if (util === undefined) {
      util = require('../../external/node-util')
    }
    let inspected = util.inspect(value)
    if (inspected.length > 128) {
      inspected = ''.concat(inspected.slice(0, 128), '...')
    }
    return "The argument '"
      .concat(name, "' ")
      .concat(reason, '. Received ')
      .concat(inspected)
  },
  TypeError,
  RangeError,
)
createErrorType(
  'ERR_INVALID_RETURN_VALUE',
  function (input, name, value) {
    let type
    if (value && value.constructor && value.constructor.name) {
      type = 'instance of '.concat(value.constructor.name)
    } else {
      type = 'type '.concat(typeof value)
    }
    return (
      'Expected '
        .concat(input, ' to be returned from the "')
        .concat(name, '"') + ' function but got '.concat(type, '.')
    )
  },
  TypeError,
)
createErrorType(
  'ERR_MISSING_ARGS',
  function (...names) {
    if (assert === undefined) {
      assert = require('../assert')
    }
    assert(names.length > 0, 'At least one arg needs to be specified')
    let msg = 'The '
    const len = names.length
    const args = names.map(function (a) {
      return '"'.concat(a, '"')
    })
    switch (len) {
      case 1:
        msg += ''.concat(args[0], ' argument')
        break
      case 2:
        msg += ''.concat(args[0], ' and ').concat(args[1], ' arguments')
        break
      default:
        msg += args.slice(0, len - 1).join(', ')
        msg += ', and '.concat(args[len - 1], ' arguments')
        break
    }
    return ''.concat(msg, ' must be specified')
  },
  TypeError,
)
module.exports.codes = codes

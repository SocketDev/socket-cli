'use strict'

const { isArray: ArrayIsArray } = Array
const TypeErrorCtor = TypeError

function flatten(arr) {
  return ArrayIsArray(arr)
    ? arr.flat(Number.POSITIVE_INFINITY)
    : flattenFromDepth(arr, Number.POSITIVE_INFINITY)
}

function flattenDepth(arr, depth) {
  if (!ArrayIsArray(arr)) {
    throw new TypeErrorCtor('Expected value to be an array')
  }
  if (typeof depth !== 'number') {
    throw new TypeErrorCtor('Expected the depth to be a number')
  }
  return arr.flat(depth)
}

function flattenDownDepth(arr, result, depth) {
  depth -= 1
  for (let i = 0, { length } = arr; i < length; i += 1) {
    const value = arr[i]
    if (depth > -1 && ArrayIsArray(value)) {
      flattenDownDepth(value, result, depth)
    } else {
      result[result.length] = value
    }
  }
  return result
}

function flattenFrom(arr) {
  return flattenDownDepth(arr, [], Number.POSITIVE_INFINITY)
}

function flattenFromDepth(arr, depth) {
  if (typeof depth !== 'number') {
    throw new TypeErrorCtor('Expected the depth to be a number')
  }
  return flattenDownDepth(arr, [], depth)
}

function flattenLegacy(arr) {
  // Support array-flatten v1 call signature.
  // https://github.com/blakeembrey/array-flatten/blob/v1.1.1/array-flatten.js#L58
  const isV1Api = arguments.length === 2
  const depth = isV1Api
    ? (arguments[1] ?? Number.POSITIVE_INFINITY)
    : Number.POSITIVE_INFINITY
  if (
    !isV1Api &&
    !ArrayIsArray(arr) &&
    // v1 accepted array-likes such as arguments objects; v2 introduced the
    // throw. Keep the throw only for true non-array-likes so both call shapes
    // keep working.
    (arr === null || typeof arr !== 'object' || typeof arr.length !== 'number')
  ) {
    throw new TypeErrorCtor('Expected value to be an array')
  }
  // v1 reads every index. Array#flat skips holes.
  return flattenFromDepth(arr, depth)
}

// Support array-flatten v1 API.
// https://github.com/blakeembrey/array-flatten/blob/v1.1.1/array-flatten.js
module.exports = flattenLegacy
// Support array-flatten v3 API.
// https://github.com/blakeembrey/array-flatten/blob/v3.0.0/src/index.ts
module.exports.flatten = flatten
// Support array-flatten v2 API.
// https://github.com/blakeembrey/array-flatten/blob/v2.1.2/array-flatten.js
module.exports.depth = flattenDepth
module.exports.from = flattenFrom
module.exports.fromDepth = flattenFromDepth

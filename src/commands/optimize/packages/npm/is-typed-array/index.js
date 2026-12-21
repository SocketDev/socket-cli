'use strict'

const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
).get

module.exports = function isTypedArray(value) {
  return typedArrayName.call(value) !== undefined
}

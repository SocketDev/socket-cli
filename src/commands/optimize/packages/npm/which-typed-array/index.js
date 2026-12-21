'use strict'

const typedArrayName = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
).get

module.exports = function whichTypedArray(value) {
  return typedArrayName.call(value) ?? false
}

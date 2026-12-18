import implementation = require('./implementation')
import getPolyfill = require('./polyfill')
import shim = require('./shim')

declare function map<T extends ArrayLike<unknown>, U>(
  array: T,
  callback: (value: T[number], index: number, array: T) => U,
  thisArg?: unknown,
): U[]
declare namespace map {
  export { implementation, getPolyfill, shim }
}
export = map

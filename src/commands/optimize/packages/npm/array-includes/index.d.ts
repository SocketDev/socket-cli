import implementation = require('./implementation')
import getPolyfill = require('./polyfill')
import shim = require('./shim')

declare function includes(
  array: ArrayLike<unknown>,
  searchElement: unknown,
  fromIndex?: number,
): boolean
declare namespace includes {
  export { implementation, getPolyfill, shim }
}
export = includes

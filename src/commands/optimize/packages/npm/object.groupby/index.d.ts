import implementation = require('./implementation')
import getPolyfill = require('./polyfill')
import shim = require('./shim')

declare const groupBy: typeof implementation & {
  implementation: typeof implementation
  getPolyfill: typeof getPolyfill
  shim: typeof shim
}
export = groupBy

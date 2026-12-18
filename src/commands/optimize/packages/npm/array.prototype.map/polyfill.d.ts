import Impl = require('./implementation')
declare function getPolyfill(): typeof Impl
export = getPolyfill

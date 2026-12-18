import Impl = require('./implementation')
declare function shim(): typeof Impl
export = shim

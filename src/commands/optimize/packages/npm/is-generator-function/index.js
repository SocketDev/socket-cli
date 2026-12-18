'use strict'

const { toString: fnToStr } = Function.prototype
const { apply: ReflectApply, getPrototypeOf: ReflectGetPrototypeOf } = Reflect
const genFuncProto = ReflectGetPrototypeOf(function* () {})
const { test: RegExpProtoTest } = RegExp.prototype
const isFnRegExp = /^\s*(?:function\s*)?\*/

module.exports = function isGeneratorFunction(fn) {
  return (
    typeof fn === 'function' &&
    (ReflectApply(RegExpProtoTest, isFnRegExp, [
      ReflectApply(fnToStr, fn, []),
    ]) ||
      ReflectGetPrototypeOf(fn) === genFuncProto)
  )
}

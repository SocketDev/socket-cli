'use strict'

const {
  isAsyncFunction: nodeIsAsyncFunction,
  isGeneratorFunction: nodeIsGeneratorFunction,
} = /*@__PURE__*/ require('node:util/types')

// Bound generators keep the function prototype but lose the native flag.
const generatorPrototype = Reflect.getPrototypeOf(function* () {})

module.exports = function isGeneratorFunction(value) {
  if (nodeIsGeneratorFunction(value)) {
    return !nodeIsAsyncFunction(value)
  }
  return (
    typeof value === 'function' &&
    Reflect.getPrototypeOf(value) === generatorPrototype
  )
}

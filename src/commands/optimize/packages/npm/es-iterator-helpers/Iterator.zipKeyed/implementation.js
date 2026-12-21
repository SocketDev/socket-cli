'use strict'

const {
  ObjectGetOwnPropertyDescriptor,
  ReflectOwnKeys,
  TypeErrorCtor,
  ensureObject,
  getIteratorFlattenable,
  getOptionsObject,
  iteratorCloseAll,
  iteratorZip,
} = require('../shared')

// Based on https://tc39.es/proposal-joint-iteration/#sec-iterator.zipkeyed.
// TC39 spec reimplementation: options is normalized by getOptionsObject()
// and `keys`/`padding` are read off the original object by spec.
// oxlint-disable-next-line socket/options-null-proto -- spec object
module.exports = function zipKeyed(iterables, options) {
  // Built-in functions that are not identified as constructors do
  // not implement [[Construct]] unless otherwise specified.
  // https://tc39.es/ecma262/#sec-ecmascript-standard-built-in-objects
  if (new.target) {
    throw new TypeErrorCtor('`Iterator.zipKeyed` is not a constructor')
  }
  // Step 1: If iterables is not an Object, throw a TypeError exception.
  ensureObject(iterables, 'iterables')

  // Step 2: Set options to ? GetOptionsObject(options).
  // Step 3: Let mode be ? Get(options, "mode").
  // Step 4: If mode is undefined, set mode to "shortest".
  const { mode = 'shortest' } = getOptionsObject(options)
  // Step 5: If mode is not one of "shortest", "longest", or "strict", throw a TypeError exception.
  if (mode !== 'longest' && mode !== 'shortest' && mode !== 'strict') {
    throw new TypeErrorCtor('Invalid mode for Iterator.zipKeyed')
  }

  // Step 6: Let paddingOption be undefined.
  let paddingOption
  // Step 7: If mode is "longest", then
  if (mode === 'longest') {
    // Step 7.a: Set paddingOption to ? Get(options, "padding").
    paddingOption = options?.padding
    // Step 7.b: If paddingOption is not undefined and paddingOption is not an Object, throw a TypeError exception.
    if (paddingOption !== undefined) {
      ensureObject(paddingOption, 'padding')
    }
  }

  // Step 8: Let iters be a new empty List.
  const iters = []
  // Step 9: Let padding be a new empty List.
  const padding = []
  // Step 10: Let allKeys be ? iterables.[[OwnPropertyKeys]]().
  const allKeys = ReflectOwnKeys(iterables)
  // Step 11: Let keys be a new empty List.
  const keys = []
  try {
    for (const key of allKeys) {
      const descriptor = ObjectGetOwnPropertyDescriptor(iterables, key)
      if (descriptor?.enumerable) {
        const value = getKeyedZipValue(descriptor, iterables)
        if (value !== undefined) {
          keys.push(key)
          iters.push(getIteratorFlattenable(value))
        }
      }
    }

    collectKeyedZipPadding(mode, paddingOption, iters.length, padding, keys)
  } catch (error) {
    iteratorCloseAll(iters, error)
  }

  const { length: iterCount } = iters

  // Step 16: Return IteratorZip(iters, mode, padding, finishResults).
  return iteratorZip(
    iters,
    mode,
    padding,
    // Step 15: Let finishResults be a new Abstract Closure with parameters (results).
    function finishResults(results) {
      // Step 15.a: Let obj be OrdinaryObjectCreate(null).
      const obj = Object.create(null)
      // Step 15.b: For each integer i such that 0 ≤ i < iterCount, in ascending order, do
      for (let i = 0; i < iterCount; i += 1) {
        // Step 15.b.i: Perform ! CreateDataPropertyOrThrow(obj, keys[i], results[i]).
        obj[keys[i]] = results[i]
      }
      // Step 15.c: Return obj.
      return obj
    },
  )
}

function collectKeyedZipPadding(mode, paddingOption, iterCount, padding, keys) {
  // Step 14: If mode is "longest", then
  if (mode === 'longest') {
    // Step 14.a: If paddingOption is undefined, then
    if (paddingOption === undefined) {
      // Step 14.a.i: Perform the following steps iterCount times:
      // Step 14.a.i.1: Append undefined to padding.
      for (let i = 0; i < iterCount; i += 1) {
        padding.push(undefined)
      }
    } else {
      // Step 14.b: For each element key of keys, do
      for (let i = 0, { length } = keys; i < length; i += 1) {
        const key = keys[i]
        // Step 14.b.i: Let value be Completion(Get(paddingOption, key)).
        // Step 14.b.ii: IfAbruptCloseIterators(value, iters).
        // Step 14.b.iii: Append value to padding.
        padding.push(paddingOption[key])
      }
    }
  }
}

function getKeyedZipValue(desc, iterables) {
  // Step 12.c.i: Let value be undefined.
  let value
  // Step 12.c.ii: If IsDataDescriptor(desc) is true, then
  if ('value' in desc) {
    // Step 12.c.ii.1: Set value to desc.[[Value]].
    value = desc.value
  } else if (desc.get) {
    // Step 12.c.iii.1: Assert: IsAccessorDescriptor(desc) is true.
    // Step 12.c.iii.2: Let getter be desc.[[Get]].
    // Step 12.c.iii.3: If getter is not undefined, then
    // Step 12.c.iii.3.a: Let getterResult be Completion(Call(getter, iterables)).
    // Step 12.c.iii.3.b: IfAbruptCloseIterators(getterResult, iters).
    // Step 12.c.iii.3.c: Set value to getterResult.
    value = desc.get.call(iterables)
  }
  return value
}

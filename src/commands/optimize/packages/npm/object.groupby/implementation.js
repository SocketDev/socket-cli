'use strict'

const { groupBy: ObjectGroupBy } = Object

// https://tc39.es/ecma262/#sec-object.groupby
module.exports =
  typeof ObjectGroupBy === 'function'
    ? ObjectGroupBy
    : function groupBy(items, callbackfn) {
        if (items === null || items === undefined) {
          throw new TypeError('Cannot convert null or undefined to object')
        }
        if (typeof callbackfn !== 'function') {
          throw new TypeError('callbackfn must be callable')
        }

        const groups = { __proto__: null }
        let index = 0
        // for...of closes the iterator if the callback or key conversion throws.
        for (const value of items) {
          if (index >= Number.MAX_SAFE_INTEGER) {
            throw new TypeError('k must be less than 2 ** 53 - 1')
          }
          const raw = callbackfn(value, index++)
          // Coerce objects once, including objects that yield a symbol.
          const key =
            (typeof raw === 'object' && raw !== null) || typeof raw === 'function'
              ? Reflect.ownKeys({ [raw]: true })[0]
              : raw
          const group = (groups[key] ??= [])
          group.push(value)
        }
        return groups
      }

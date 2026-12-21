'use strict'

function isRegExpProtoFlagsOrderBuggy(flagsGetter) {
  if (typeof flagsGetter !== 'function') {
    return true
  }
  let calls = ''
  flagsGetter.call({
    // eslint-disable-next-line getter-return
    get hasIndices() {
      calls += 'd'
    },

    // eslint-disable-next-line getter-return
    get sticky() {
      calls += 'y'
    },
  })
  return calls !== 'dy'
}

module.exports = {
  isRegExpProtoFlagsOrderBuggy,
}

'use strict'

const MagicString = require('magic-string')

function socketModifyPlugin({ find, replace, sourcemap = true }) {
  return {
    name: 'socket-modify',
    renderChunk(code, chunk) {
      find.lastIndex = 0
      let match = find.exec(code)
      if (!match) {
        return null
      }
      const s = new MagicString(code)
      do {
        const [id] = match
        const value =
          typeof replace === 'function' ? replace(id, chunk) : replace
        s.overwrite(match.index, match.index + id.length, value)
      } while (find.global && (match = find.exec(code)))
      return {
        code: s.toString(),
        map: sourcemap ? s.generateMap() : null,
      }
    },
  }
}

module.exports = socketModifyPlugin

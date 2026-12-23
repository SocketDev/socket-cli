import { normalizePath } from '../lib/path.js'

export function transformStaticCode(code, id) {
  const file = normalizePath(id)
  if (file.endsWith('/node_modules/meow/build/dependencies.js')) {
    // Native targets have bind. Let Rollup drop the legacy polyfill.
    return code.replace(
      'Function.prototype.bind || implementation',
      'Function.prototype.bind',
    )
  }
  if (file.includes('/node_modules/@opentui/core/')) {
    // The CLI doesn't ship the tree-sitter worker. Use OpenTUI's fallback
    // so Rollup can drop the Node shim that evaluates a bootstrap string.
    const source = code.replace(
      'return createNodeWorkerConstructor(nodeWorkerThreads);',
      'return UnsupportedWorker;',
    )
    // Keep the normal struct codecs, including packListInto support. Drop
    // the optional fast paths that compile functions after warmup.
    return source.replace(
      /if \((?:plain|reduced)Primitive\w+ [^\n]+\bplainPrimitiveSpecializationThreshold\)+ \{/gu,
      'if (false) {',
    )
  }
  if (file.includes('/node_modules/synp/lib/')) {
    // Import just the two helpers Synp uses, so it skips Lodash templates.
    return code.replace(
      /const \{ (has|pick) \} = require\('lodash'\)/gu,
      "const $1 = require('lodash/$1')",
    )
  }
  if (file.endsWith('/node_modules/lodash/_root.js')) {
    return code.replace("Function('return this')()", 'globalThis')
  }
  if (file.endsWith('/node_modules/@yarnpkg/lockfile/index.js')) {
    // Native targets have globalThis and accept only function callbacks.
    return code
      .replace("Function('return this')()", 'globalThis')
      .replace("typeof fn == 'function' ? fn : Function(fn)", 'fn')
  }
  if (file.endsWith('/node_modules/@iarna/toml/lib/toml-parser.js')) {
    return code.replace(
      `eval("require('util').inspect")`,
      "require('node:util').inspect",
    )
  }
  return null
}

export const seaStaticCode = {
  name: 'socket-sea-static-code',
  transform: { order: 'pre', handler: transformStaticCode },
}

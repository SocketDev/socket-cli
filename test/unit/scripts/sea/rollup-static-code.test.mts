import { expect, it } from 'vitest'

import { transformStaticCode } from '../../../../scripts/sea/rollup-static-code.mjs'

it('leaves matching code in unrelated modules alone', () => {
  expect(
    transformStaticCode("Function('return this')()", '/project/src/index.js'),
  ).toBeNull()
})

it('uses the built-in OpenTUI codecs and skips the Node worker shim', () => {
  const code = `
    if (nodeWorkerThreads) {
      return createNodeWorkerConstructor(nodeWorkerThreads);
    }
    if (plainPrimitivePackListInto || objects.length > 1 && plainPrimitivePackListIntoItems >= plainPrimitiveSpecializationThreshold) {
      return generatePacker()
    }
    return packListInto()
  `
  const result = transformStaticCode(
    code,
    '/node_modules/@opentui/core/chunk.js',
  )
  expect(result).toContain('return UnsupportedWorker;')
  expect(result).toContain('if (false) {')
  expect(result).toContain('return packListInto()')
  expect(transformStaticCode(code, '/project/src/index.js')).toBeNull()
})

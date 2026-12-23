import { expect, it } from 'vitest'

import { transformStaticCode } from '../../../../scripts/sea/rolldown-static-code.mjs'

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

it('uses cross-spawn 8 only for native Windows', () => {
  const module = '/project/src/utils/spawn-platform.mts'
  const code = "export { spawn, sync as spawnSync } from 'cross-spawn'"
  expect(transformStaticCode(code, module, 'win32')).toBe(
    "export { spawn, spawnSync } from 'cross-spawn-windows'",
  )
  for (const platform of ['darwin', 'linux']) {
    expect(transformStaticCode(code, module, platform)).toBe(
      "export { spawn, spawnSync } from 'node:child_process'",
    )
  }
})

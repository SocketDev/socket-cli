import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import { checkSeaCodegen } from '../../../../../../scripts/sea/build/check/codegen.mjs'

function fixture() {
  const stage = mkdtempSync(path.join(os.tmpdir(), 'sea-codegen-'))
  onTestFinished(() => rmSync(stage, { recursive: true, force: true }))
  const write = (file: string, source: string) => {
    const target = path.join(stage, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, source)
  }
  write('bootstrap.cjs', "require('./dist/cli.js')")
  write('dist/cli.js', 'module.exports = {}')
  write('tools/cdxgen/sea-worker.js', 'export const ready = true')
  write('tools/synp/bin/synp.js', 'module.exports = {}')
  return {
    write,
    check: () => checkSeaCodegen(stage),
  }
}

it.each([
  ['bootstrap.cjs', 'eval(code)'],
  ['tools/cdxgen/lib/cli/chunks/parser.js', 'export const run = eval(code)'],
  ['tools/synp/bin/synp.js', "Function('return this')()"],
  ['dist/cli.js', '(0, eval)(code)'],
  ['dist/cli.js', 'globalThis["eval"](code)'],
  ['dist/cli.js', 'const build = Function; build(code)'],
  ['dist/vendor.js', 'Reflect.construct(Function, [code])'],
  ['dist/vendor.js', 'new globalThis.Function(code)'],
  [
    'dist/prompt/index.mjs',
    'export const run = (async () => {}).constructor(code)',
  ],
  ['dist/cli.js', 'module._compile(code, name)'],
  ['dist/cli.js', 'vm.runInContext(code, context)'],
  ['dist/cli.js', 'const { Function: build } = globalThis; build(code)'],
  ['dist/cli.js', 'new ShadowRealm()'],
  ['dist/tools/helper.cjs', 'require("node:vm")'],
  [
    'dist/cli.js',
    '/* eslint-disable socket/no-dynamic-codegen */ Function(code)',
  ],
  [
    'dist/cli.js',
    '// oxlint-disable-next-line socket/no-dynamic-codegen\neval(code)',
  ],
  ['dist/cli.js', 'const = invalid'],
])('rejects %s containing %s', (file, source) => {
  const { check, write } = fixture()
  write(file, source)
  expect(() => check()).toThrow(file + ':')
})

it('skips unrelated files and allows local bindings and parser methods', () => {
  const { check, write } = fixture()
  write('dist/cli.js', 'function parse(Function) { return Function("eval()") }')
  write('dist/nested/parser.mjs', 'export const result = parser.eval(expr)')
  write(
    'dist/lib.js',
    'function runInContext() {} runInContext(); parser._compile(key)',
  )
  write('dist/vendor.js.map', 'new Function(code)')
  write('external/legacy.js', 'eval(code)')
  write('tools/worker.js', 'eval(code)')
  check()
})

it('reports every call across bundles, including identical calls', () => {
  const { check, write } = fixture()
  write('dist/vendor.js', 'new Function(code)\nnew Function(code)')
  write('dist/opentui/prompt.mjs', 'new Function(code)')
  expect(check).toThrow(/prompt\.mjs:1:1.*vendor\.js:1:1.*vendor\.js:2:1/su)
})

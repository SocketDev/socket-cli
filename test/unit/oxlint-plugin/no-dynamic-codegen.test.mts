import { Linter } from 'eslint'
import { expect, it, vi } from 'vitest'

import socket from '../../../.config/oxlint-plugin/index.mjs'
import {
  bindingFor,
  create,
  globalName,
  isVm,
  literalText,
  memberOrigin,
  originOf,
  propertyName,
  remember,
  visitBinding,
  visitCall,
  visitImport,
} from '../../../.config/oxlint-plugin/rules/no-dynamic-codegen.mjs'

function lint(code: string) {
  return new Linter().verify(code, {
    plugins: { socket },
    rules: { 'socket/no-dynamic-codegen': 'error' },
  })
}

it.each([
  'Function.call(null, code)',
  'Function`return 1`',
  'function run() { build(code) } const build = Function; run()',
  'let run = eval; function cleanup() { run = parse } run(code)',
  'module.require("node:vm")',
  'export * from "vm"',
  'export { Script } from "node:vm"',
  'import {createRequire} from "node:module"; createRequire(import.meta.url)("vm")',
  'const Module = require("module"); new Module()._compile(code, filename)',
  'import Module from "node:module"; Module.prototype._compile.call(m, code, id)',
  'let run; function load() { run = eval; run(code) }',
  'function run(context) { const Function = context.Function; Function(code) }',
  'let Function; Function = ctx["Function"]; new Function(code)',
  'const run = Function.bind(null); run(code)',
  'let run; run = eval; run?.(code)',
  'Reflect.get(globalThis, "Function")(code)',
  'Reflect.apply(eval, null, [code])',
  'const { ["eval"]: run } = self; run(code)',
  'Object.getPrototypeOf(async () => {}).constructor(code)',
  'function fn() {} fn.constructor(code)',
  'new Module.prototype._compile(code)',
  'import vm from "node:vm"',
  'import("vm")',
  'process.getBuiltinModule("vm")',
  'const run = Function; { const run = safe; run() } run(code)',
])('flags the dynamic call in %s', code => {
  expect(lint(code)).toMatchObject([{ messageId: 'dynamic' }])
})

it.each([
  'new node.Worker(source, { eval: true })',
  'import { Worker as Thread } from "node:worker_threads"; new Thread(code, { eval: true })',
  'const { Worker: W } = require("worker_threads"); new W(code, { eval: true })',
])('flags an evaluated worker in %s', code => {
  expect(lint(code)).toMatchObject([{ messageId: 'worker' }])
})

it.each([
  'let run = parse; function load() { run = eval } run(code)',
  'function parse(Function) { Function(code); this.Function(code) }',
  'const map = Function.call.bind(Array.prototype.map); map(items, fn)',
  'const bind = Function.bind; const bindable = bind.bind(bind); bindable(fn)',
  'const run = Function; function f(run) { run(code) }',
  'let run = eval; run = parse; run(code)',
  'function f(globalThis) { globalThis.eval(code) }',
  'const vm = parser; vm.runInContext(code)',
  'import("node:v8")',
  'export { x } from "./module.js"',
  'new Worker(filename, { eval: false })',
  'new node.Worker(filename, { type: "module" })',
  'function run(Worker) { new Worker(file, { eval: true }) }',
  'import { createRequire } from "other"; createRequire(id)("vm")',
  'function f(){ return a() } const a = b, b = a',
])('allows %s', code => {
  expect(lint(code)).toEqual([])
})

it('only reads static names', () => {
  const key = { type: 'Identifier', name: 'eval' }
  expect(propertyName(key, true)).toBeUndefined()
  expect(propertyName(key, false)).toBe('eval')
  expect(
    literalText({
      type: 'TemplateLiteral',
      expressions: [],
      quasis: [{ value: { cooked: 'vm' } }],
    }),
  ).toBe('vm')
  expect(isVm('node:vm')).toBe(true)
  expect(globalName('self')).toBe('globalThis')
  expect(memberOrigin('globalThis', 'Function')).toBe('Function')
  expect(memberOrigin('parser', 'eval')).toBeUndefined()
})

it('keeps aliases local to one rule instance', () => {
  const binding = { defs: [{ type: 'Variable' }] }
  const scope = { set: new Map([['run', binding]]) }
  const sourceCode = { getScope: () => ({ set: new Map(), upper: scope }) }
  const context = { sourceCode, report: vi.fn() }
  const state = { context, aliases: new Map() }
  const run = { type: 'Identifier', name: 'run' }
  const call = { callee: run, arguments: [] }
  const assign = {
    operator: '=',
    left: run,
    right: { type: 'Identifier', name: 'Function' },
  }
  expect(bindingFor(sourceCode, run)).toBe(binding)
  remember(state, run, 'eval')
  expect(originOf(state, run)).toBe('eval')
  visitBinding(state, assign)
  visitCall(state, call)
  expect(context.report).toHaveBeenCalledWith(
    expect.objectContaining({ data: { target: 'Function' } }),
  )
  visitImport(state, {
    importKind: 'type',
    source: { type: 'Literal', value: 'vm' },
  })
  const first = create(context)
  first.AssignmentExpression(assign)
  create(context).CallExpression(call)
  expect(context.report).toHaveBeenCalledTimes(1)
  first.CallExpression(call)
  expect(context.report).toHaveBeenCalledTimes(2)
})

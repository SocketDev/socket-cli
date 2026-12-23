// Track the origin of a call through simple aliases in the generated JS.
// Keys are scope bindings so equal names in different scopes stay independent.
const constructors = new Set([
  'Function',
  'AsyncFunction',
  'GeneratorFunction',
  'AsyncGeneratorFunction',
])
const roots = new Set(['globalThis', 'global', 'self', 'window'])
const blocked = new Set([
  ...constructors,
  'eval',
  'ShadowRealm',
  'module._compile',
  'vm',
])
const globals = new Set([
  ...blocked,
  'Object',
  'Reflect',
  'require',
  'process',
  'module',
  'Module',
  'Worker',
])

export function literalText(expr) {
  if (expr?.type === 'Literal' && typeof expr.value === 'string') {
    return expr.value
  }
  if (expr?.type === 'TemplateLiteral' && !expr.expressions.length) {
    return expr.quasis[0].value.cooked
  }
  return undefined
}

export function propertyName(key, computed) {
  return !computed && key.type === 'Identifier' ? key.name : literalText(key)
}

export function bindingFor(source, id) {
  for (let scope = source.getScope(id); scope; scope = scope.upper) {
    const binding = scope.set.get(id.name)
    if (binding?.defs.length) {
      return binding
    }
  }
  return undefined
}

export function globalName(name) {
  if (roots.has(name)) {
    return 'globalThis'
  }
  return globals.has(name) ? name : undefined
}

export function memberOrigin(owner, key) {
  if (!owner || !key) {
    return undefined
  }
  if (owner === 'worker_threads' && key === 'Worker') {
    return 'Worker'
  }
  if (owner === 'globalThis') {
    return globalName(key)
  }
  if (
    owner === 'vm' &&
    [
      'Script',
      'SourceTextModule',
      'compileFunction',
      'runInContext',
      'runInNewContext',
      'runInThisContext',
    ].includes(key)
  ) {
    return 'vm'
  }
  if (owner === 'module' || owner === 'Module') {
    if (key === 'constructor') {
      return owner === 'module' ? 'Module' : 'Function'
    }
    if (key === 'prototype' || key === 'Module') {
      return 'Module'
    }
    if (key === 'createRequire' || key === 'require') {
      return key
    }
    if (key === '_compile') {
      return 'module._compile'
    }
  }
  if (
    key === 'constructor' &&
    (owner === 'function' || constructors.has(owner))
  ) {
    return 'Function'
  }
  if (key === 'prototype' && constructors.has(owner)) {
    return 'function'
  }
  if (owner === 'Reflect' || owner === 'Object' || owner === 'process') {
    return owner + '.' + key
  }
  return undefined
}

export function isVm(name) {
  return name === 'node:vm' || name === 'vm'
}

export function builtinOrigin(name) {
  if (isVm(name)) {
    return 'vm'
  }
  if (name === 'module' || name === 'node:module') {
    return 'Module'
  }
  if (name === 'worker_threads' || name === 'node:worker_threads') {
    return 'worker_threads'
  }
  return undefined
}

export function originOf(state, expr) {
  if (!expr) {
    return undefined
  }
  switch (expr.type) {
    case 'Identifier': {
      const binding = bindingFor(state.context.sourceCode, expr)
      if (!binding) {
        return globalName(expr.name)
      }
      if (state.aliases.has(binding)) {
        return state.aliases.get(binding)
      }
      const def = binding.defs[0]
      if (def.type === 'ImportBinding') {
        const owner = builtinOrigin(literalText(def.parent.source))
        const key = def.node.imported
        const name = key && propertyName(key, false)
        return name && name !== 'default' ? memberOrigin(owner, name) : owner
      }
      // A function body can reference a const declared later. Mark it
      // before following its initializer so circular aliases terminate.
      if (def.parent?.kind === 'const' && def.node.id.type === 'Identifier') {
        state.aliases.set(binding, undefined)
        const origin = originOf(state, def.node.init)
        state.aliases.set(binding, origin)
        return origin
      }
      if (['FunctionName', 'ClassName'].includes(def.type)) {
        return 'function'
      }
      return undefined
    }
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
    case 'ClassExpression':
      return 'function'
    case 'ChainExpression':
    case 'TSAsExpression':
    case 'TSNonNullExpression':
    case 'ParenthesizedExpression':
      return originOf(state, expr.expression)
    case 'SequenceExpression':
      return originOf(state, expr.expressions.at(-1))
    case 'MemberExpression':
      return memberOrigin(
        originOf(state, expr.object),
        propertyName(expr.property, expr.computed),
      )
    case 'NewExpression':
      return originOf(state, expr.callee) === 'Module' ? 'module' : undefined
    case 'CallExpression': {
      if (
        expr.callee.type === 'MemberExpression' &&
        propertyName(expr.callee.property, expr.callee.computed) === 'bind'
      ) {
        return originOf(state, expr.callee.object)
      }
      const fn = originOf(state, expr.callee)
      const [first, second] = expr.arguments
      if (fn === 'Reflect.get') {
        return memberOrigin(originOf(state, first), literalText(second))
      }
      if (fn === 'Object.getPrototypeOf' || fn === 'Reflect.getPrototypeOf') {
        if (originOf(state, first) === 'function') {
          return 'function'
        }
      }
      if (fn === 'createRequire') {
        return 'require'
      }
      if (fn === 'require' || fn === 'process.getBuiltinModule') {
        return builtinOrigin(literalText(first))
      }
      break
    }
  }
  return undefined
}

export function remember(state, target, origin) {
  if (target.type === 'Identifier') {
    const binding = bindingFor(state.context.sourceCode, target)
    if (binding) {
      // Nested writes apply inside that function. Restore the outer alias
      // on exit because visiting a function does not mean it ran.
      const scope = state.context.sourceCode.getScope(target).variableScope
      if (scope && scope !== binding.scope?.variableScope) {
        let saved = state.outerAliases.get(scope.block)
        if (!saved) {
          saved = new Map()
          state.outerAliases.set(scope.block, saved)
        }
        if (!saved.has(binding)) {
          saved.set(binding, state.aliases.get(binding))
        }
      }
      state.aliases.set(binding, origin)
    }
  } else if (target.type === 'AssignmentPattern') {
    remember(state, target.left, origin)
  } else if (target.type === 'ObjectPattern') {
    for (const item of target.properties) {
      if (item.type === 'Property') {
        const key = propertyName(item.key, item.computed)
        remember(state, item.value, memberOrigin(origin, key))
      }
    }
  }
}

export function restoreAliases(state, node) {
  const saved = state.outerAliases.get(node)
  if (saved) {
    for (const [binding, origin] of saved) {
      state.aliases.set(binding, origin)
    }
  }
}

export function visitBinding(state, node) {
  const declaration = node.type === 'VariableDeclarator'
  if (!declaration && node.operator !== '=') {
    return
  }
  const target = declaration ? node.id : node.left
  const value = declaration ? node.init : node.right
  if (!value) {
    return
  }
  // Libraries can copy constructors from a runtime context, as in
  // `const Function = context.Function`. Parser methods like this.Function()
  // and unrelated parameters named Function are still ordinary calls.
  if (
    constructors.has(target.name) &&
    value.type === 'MemberExpression' &&
    propertyName(value.property, value.computed) === target.name
  ) {
    remember(state, target, target.name)
  } else {
    remember(state, target, originOf(state, value))
  }
}

export function evaluatesWorkerSource(node, fn) {
  const { callee } = node
  const options = node.arguments[1]
  return (
    node.type === 'NewExpression' &&
    (fn === 'Worker' ||
      (callee.type === 'MemberExpression' &&
        propertyName(callee.property, callee.computed) === 'Worker')) &&
    options?.type === 'ObjectExpression' &&
    options.properties.some(
      item =>
        item.type === 'Property' &&
        propertyName(item.key, item.computed) === 'eval' &&
        item.value.type === 'Literal' &&
        item.value.value === true,
    )
  )
}

export function visitCall(state, node) {
  const { callee } = node
  const fn = originOf(state, callee)
  let target = fn
  if (fn === 'Reflect.construct' || fn === 'Reflect.apply') {
    target = originOf(state, node.arguments[0])
  } else if (
    callee.type === 'MemberExpression' &&
    ['call', 'apply'].includes(propertyName(callee.property, callee.computed))
  ) {
    target = originOf(state, callee.object)
  } else if (
    (fn === 'require' || fn === 'process.getBuiltinModule') &&
    isVm(literalText(node.arguments[0]))
  ) {
    target = 'vm'
  }
  if (evaluatesWorkerSource(node, fn)) {
    state.context.report({ node, messageId: 'worker' })
  } else if (blocked.has(target)) {
    state.context.report({ node, messageId: 'dynamic', data: { target } })
  }
}

export function visitTag(state, node) {
  const target = originOf(state, node.tag)
  if (constructors.has(target)) {
    state.context.report({ node, messageId: 'dynamic', data: { target } })
  }
}

export function visitImport(state, node) {
  if (node.importKind !== 'type' && isVm(literalText(node.source))) {
    state.context.report({
      node,
      messageId: 'dynamic',
      data: { target: 'node:vm' },
    })
  }
}

export function create(context) {
  const state = { context, aliases: new Map(), outerAliases: new WeakMap() }
  const call = visitCall.bind(null, state)
  const bind = visitBinding.bind(null, state)
  const load = visitImport.bind(null, state)
  const restore = restoreAliases.bind(null, state)
  return {
    'ArrowFunctionExpression:exit': restore,
    'FunctionDeclaration:exit': restore,
    'FunctionExpression:exit': restore,
    'StaticBlock:exit': restore,
    AssignmentExpression: bind,
    VariableDeclarator: bind,
    CallExpression: call,
    NewExpression: call,
    TaggedTemplateExpression: visitTag.bind(null, state),
    ExportAllDeclaration: load,
    ExportNamedDeclaration: load,
    ImportDeclaration: load,
    ImportExpression: load,
  }
}

export const noDynamicCodegen = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      worker: 'Load a worker file instead of evaluating a source string.',
      dynamic:
        'Replace {{target}} with static code before compiling the native CLI.',
    },
  },
  create,
}

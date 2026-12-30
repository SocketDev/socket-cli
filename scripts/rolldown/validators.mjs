import { fileURLToPath } from 'node:url'

import { bundleCompact } from 'ata-validator/build'
import { parseAst } from 'rolldown/parseAst'

import schemas from '../../src/validation/schemas.mts'

const compiled = fileURLToPath(
  new URL('../../src/validation/compiled.mts', import.meta.url),
)

// Ata can emit null for a missing check or a stub that returns no errors.
// Inspect the default export without running the generated code.
export function checkBundle(code) {
  const { body } = parseAst(code)
  const exported = body.find(node => node.type === 'ExportDefaultDeclaration')
  const name = exported?.declaration.name
  const arrays = new Map(
    body
      .filter(node => node.type === 'VariableDeclaration')
      .flatMap(node => node.declarations)
      .filter(node => node.init?.type === 'ArrayExpression')
      .map(node => [node.id.name, node.init.elements]),
  )
  const checks = arrays.get(name)
  // A reference such as EF[3] is only useful if that slot exists.
  function pointsToFunction(node, table) {
    return (
      node?.type === 'MemberExpression' &&
      node.computed &&
      node.object.name === table &&
      Number.isInteger(node.property.value) &&
      arrays.get(table)?.[node.property.value]?.type === 'FunctionExpression'
    )
  }

  if (
    !name ||
    checks?.length !== schemas.length ||
    // A complete entry calls a factory with a shared error handler, EF[i].
    checks.some(
      node =>
        node?.type !== 'CallExpression' ||
        !pointsToFunction(node.callee, 'H') ||
        !pointsToFunction(node.arguments[1], 'EF'),
    )
  ) {
    throw new Error(
      'Ata failed to compile all CLI validators with field errors.',
    )
  }
}

export const validators = {
  name: 'socket-validators',
  load(id) {
    if (id !== compiled) {
      return null
    }
    const code = bundleCompact(schemas, { format: 'esm' })
    checkBundle(code)
    return code
  },
}

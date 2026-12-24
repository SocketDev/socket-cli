'use strict'

function propertyName(node) {
  return node.computed ? node.property.value : node.property.name
}

function isExitCode(node) {
  return node?.object?.name === 'process' && propertyName(node) === 'exitCode'
}

function codeAssignment(statement) {
  const expr = statement.expression
  return expr?.type === 'AssignmentExpression' && isExitCode(expr.left)
    ? expr
    : undefined
}

function setsOne(statement) {
  const expr = codeAssignment(statement)
  return expr?.operator === '=' && expr.right.value === 1
}

function setsCiStatus(statement) {
  return statement.expression?.callee?.name === 'setCiExitCode'
}

function guardsCiStatus(statement) {
  if (statement.type !== 'IfStatement') {
    return false
  }
  const { consequent, test } = statement
  return (
    test.operator === '!' &&
    isExitCode(test.argument) &&
    (setsCiStatus(consequent) ||
      (consequent.type === 'BlockStatement' &&
        consequent.body.some(setsCiStatus)))
  )
}

function returnsFailure(value, call) {
  if (
    !value ||
    value === call ||
    value.name === 'undefined' ||
    value.operator === 'void'
  ) {
    return false
  }
  if (value.type === 'Literal') {
    return value.value === false
  }
  if (value.type === 'ObjectExpression') {
    return value.properties.some(
      ({ key, value }) =>
        (key?.name === 'ok' && value?.value === false) ||
        (key?.name === 'status' && value?.value === 'hardFailure'),
    )
  }
  return true
}

function lacksFailureStatus(path, call) {
  let handled = false
  for (const statement of path) {
    if (statement.type === 'ThrowStatement') {
      return false
    }
    if (statement.type === 'ReturnStatement') {
      return !handled && !returnsFailure(statement.argument, call)
    }
    const assignment = codeAssignment(statement)
    if (assignment) {
      const { operator, right } = assignment
      const failure =
        right.name !== 'undefined' &&
        right.operator !== 'void' &&
        (right.type !== 'Literal' || Number(right.value) > 0)
      if (operator === '=') {
        handled = failure
      } else if (operator === '||=') {
        handled ||= failure
      }
    } else if (setsCiStatus(statement) || guardsCiStatus(statement)) {
      handled = true
    }
  }
  return !handled
}

// Only inspect statements on the path to this call and out of its catch.
// A return in an inner block can skip an outer throw or status assignment.
function unhandledCatch(call) {
  const path = []
  for (let node = call; node.parent; node = node.parent) {
    if (node.type.includes('Function')) {
      return false
    }
    if (node.type === 'CatchClause') {
      return lacksFailureStatus(path, call)
    }
    if (node.type === 'ReturnStatement' || node.type === 'ThrowStatement') {
      path.push(node)
    }
    if (node.parent.type === 'BlockStatement') {
      const { body } = node.parent
      const index = body.indexOf(node)
      path.unshift(...body.slice(0, index))
      path.push(...body.slice(index + 1))
    }
  }
  return false
}

module.exports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      pair: 'Use failCommand() to set exit code 1 and print the error.',
      caught:
        'Use failCommand() or pass the error to the caller. logger.fail() alone can exit with code 0.',
    },
  },
  create(context) {
    return {
      'CallExpression[callee.object.name="logger"]'(node) {
        if (propertyName(node.callee) !== 'fail') {
          return
        }
        const block = node.parent.parent
        if (unhandledCatch(node)) {
          context.report({ node, messageId: 'caught' })
        } else if (
          block.type === 'BlockStatement' &&
          block.body.some(setsOne)
        ) {
          context.report({ node, messageId: 'pair' })
        }
      },
    }
  },
}

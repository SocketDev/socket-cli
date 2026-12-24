import { Linter } from 'eslint'
import { expect, it } from 'vitest'

import commandFailure from '../../../.config/eslint-plugin/command-failure.cjs'

function lint(body: string) {
  return new Linter().verify(
    `function run() { try {} catch (error) { ${body} } }`,
    {
      plugins: { socket: { rules: { 'command-failure': commandFailure } } },
      rules: { 'socket/command-failure': 'error' },
    },
  )
}

it.each([
  'logger.fail("Failed"); logger.warn(error.message)',
  'logger.fail("Failed"); return',
  'if (error) { logger.fail("Failed"); return }',
  'logger.fail("Failed"); return undefined',
  'if (quiet) { logger.fail("Failed"); return } throw error',
  'if (quiet) logger.fail("Failed")',
  'return logger.fail("Failed")',
  'return void logger.fail("Failed")',
  'logger.fail("Failed"); if (ci) { setCiExitCode("api") }',
  'logger.fail("Failed"); return { ok: true }',
  'logger.fail("Failed"); return 0',
  'logger["fail"]("Failed"); process.exitCode = void 0',
  'logger.fail("Failed"); process.exitCode ||= 0',
  'logger.fail("Failed"); process.exitCode = 1; process.exitCode = 0',
  'const exitCode = "other"; logger.fail("Failed"); process[exitCode] = 2',
  'logger.fail("Failed"); if (data.ok && !process.exitCode) { setCiExitCode("infrastructure") }',
  'logger.fail("Failed"); if (verbose && !process.exitCode) { setCiExitCode("api") }',
  'logger.fail("Failed"); process.exitCode = "0"',
  'logger.fail("Failed"); process.exitCode = 2; process.exitCode = 0',
  'logger.fail("Failed"); process.exitCode = undefined',
  'process.exitCode = 0; logger.fail("Failed")',
  'logger.fail("Failed"); function later() { process.exitCode = 1 }',
])('flags a caught error that can look like success (%s)', body => {
  expect(lint(body)).toMatchObject([{ messageId: 'caught' }])
})

it.each([
  'process.exitCode = 1; logger.fail("Failed")',
  'process.exitCode = 1; spinner.stop(); logger.fail("Failed")',
  'logger.fail("Failed"); process.exitCode = 1',
])('keeps logging and status in one call (%s)', body => {
  expect(lint(body)).toMatchObject([{ messageId: 'pair' }])
})

it.each([
  'failCommand("Failed")',
  'logger.warn("Try again")',
  'const fail = "warn"; logger[fail]("Failed")',
  'logger.fail("Failed"); process.exitCode ||= 1',
  'process.exitCode ||= result.code || 1; logger.fail("Failed")',
  'logger.fail("Failed"); process["exitCode"] = 2',
  'logger.fail("Failed"); if (!process.exitCode) setCiExitCode("api")',
  'setCiExitCode("api"); if (error) { logger.fail("Failed") }',
  'function nested() { logger.fail("Failed") }',
  'logger.fail("Failed"); if (!process.exitCode) { setCiExitCode(data.ok ? "infrastructure" : "api") }',
  'logger.fail("Failed"); throw error',
  // These values pass the failure to the caller. They do not set a process status.
  'logger.fail("Failed"); return { ok: false }',
  'logger.fail("Failed"); return { status: "hardFailure" }',
  'logger.fail("Failed"); return false',
  'logger.fail("Failed"); return error',
  'process.exitCode = 2; if (bad) { logger.fail("Bad input"); return }',
  'setCiExitCode("api"); logger.fail("Failed")',
  'logger.fail("Failed"); if (!process.exitCode) { setCiExitCode("infrastructure") }',
  'process.exitCode = 2; logger.fail("Bad input")',
])('allows handled errors and warnings (%s)', body => {
  expect(lint(body)).toEqual([])
})

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import { fingerprintSeaBuildInputs } from '../../../../../scripts/sea/build/input-fingerprint.mts'
import { SIGNED_OPENTUI_PATH } from '../../../../../scripts/sea/stage/opentui.mts'

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sea-build-inputs-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

it('detects shared source edits, additions, and removals outside the build directory', async () => {
  const root = await fixture()
  const directory = path.join(root, 'src/commands')
  await mkdir(directory, { recursive: true })
  const source = path.join(directory, 'scan.mts')
  await writeFile(source, 'export const value = 1')
  const original = await fingerprintSeaBuildInputs(root, {})

  const { atime, mtime } = await stat(source)
  await writeFile(source, 'export const value = 2')
  await utimes(source, atime, mtime)
  const edited = await fingerprintSeaBuildInputs(root, {})
  expect(edited).not.toBe(original)

  const newSource = path.join(directory, 'config.mts')
  await writeFile(newSource, 'export const config = {}')
  expect(await fingerprintSeaBuildInputs(root, {})).not.toBe(edited)
  await rm(newSource)
  expect(await fingerprintSeaBuildInputs(root, {})).toBe(edited)
})

it.each([
  '.config/release-tools.json',
  '.config/oxlint-plugin/index.mjs',
  '.config/oxlint-plugin/rules/no-dynamic-codegen.mjs',
  'scripts/rolldown/validators.mjs',
  'scripts/sea/build/check/codegen.mjs',
  'scripts/sea/build.mts',
  'scripts/sea/rolldown-static-code.mjs',
  'scripts/sea/stage/uv-pins.json',
  'scripts/paths/uv.mts',
])('invalidates a build when %s changes', async file => {
  const root = await fixture()
  const input = path.join(root, file)
  await mkdir(path.dirname(input), { recursive: true })
  await writeFile(input, 'original')
  const original = await fingerprintSeaBuildInputs(root, {})
  await writeFile(input, 'changed')
  expect(await fingerprintSeaBuildInputs(root, {})).not.toBe(original)
})

it('reuses the same inputs after changes to npm-only entry points and test files', async () => {
  const root = await fixture()
  await mkdir(path.join(root, 'src'), { recursive: true })
  await mkdir(path.join(root, 'test'), { recursive: true })
  const source = path.join(root, 'src/npm-cli.mts')
  const test = path.join(root, 'test/scan.test.mts')
  await writeFile(source, 'npm entry')
  await writeFile(test, 'suite')
  const original = await fingerprintSeaBuildInputs(root, {})

  await writeFile(source, 'edited npm entry')
  await writeFile(test, 'edited suite')
  expect(await fingerprintSeaBuildInputs(root, {})).toBe(original)

  const config = path.join(root, '.config')
  await mkdir(config)
  await writeFile(
    path.join(config, 'rolldown.sea.config.mjs'),
    'new Rolldown config',
  )
  expect(await fingerprintSeaBuildInputs(root, {})).not.toBe(original)
})

it('detects changes to the tracked override executable mode', async () => {
  const root = await fixture()
  const overrides = path.join(root, 'src/commands/optimize/packages/npm/widget')
  await mkdir(overrides, { recursive: true })
  const entry = path.join(overrides, 'index.js')
  await writeFile(entry, 'module.exports = 1')
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '--', entry], { cwd: root })
  const original = await fingerprintSeaBuildInputs(root, {})

  execFileSync('git', ['update-index', '--chmod=+x', '--', entry], {
    cwd: root,
  })
  const executable = await fingerprintSeaBuildInputs(root, {})
  expect(executable).not.toBe(original)
})

it('tracks signed OpenTUI bytes independently of the temporary path', async () => {
  const root = await fixture()
  const original = await fingerprintSeaBuildInputs(root, {})
  const library = path.join(root, 'libopentui.dylib')
  const env = { [SIGNED_OPENTUI_PATH]: library }
  await writeFile(library, 'signed library')
  const signed = await fingerprintSeaBuildInputs(root, env)
  expect(signed).not.toBe(original)
  const copy = path.join(root, 'copied.dylib')
  await writeFile(copy, 'signed library')
  expect(
    await fingerprintSeaBuildInputs(root, { [SIGNED_OPENTUI_PATH]: copy }),
  ).toBe(signed)
  await writeFile(library, 'other signed library')
  expect(await fingerprintSeaBuildInputs(root, env)).not.toBe(signed)
})

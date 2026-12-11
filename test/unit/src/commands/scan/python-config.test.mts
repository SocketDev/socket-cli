import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'

import {
  convertPythonScanConfig,
  migratePythonScanConfig,
} from '../../../../../src/commands/scan/python-config.mts'
import { readOrDefaultSocketJsonUp } from '../../../../../src/utils/socket-json.mts'

it.each([
  ['config.toml', 'repo = "shop"\nbranch = "main"\nworkspace = "team"'],
  ['config.JSON', '{"repo":"shop","branch":"main","workspace":"team"}'],
  [
    'config.toml',
    'repo = "other"\n[socketcli]\nrepo="shop"\nbranch="main"\nworkspace="team"',
  ],
  [
    'config.json',
    '{"repo":"other","socketcli":{"repo":"shop","branch":"main","workspace":"team"}}',
  ],
])('maps flat or scoped defaults in %s', (filename, source) => {
  expect(
    convertPythonScanConfig(source, filename).defaults.scan.create,
  ).toEqual({
    repo: 'shop',
    branch: 'main',
    workspace: 'team',
  })
})

it.each([
  ['bad.yaml', 'repo: shop', '.toml or .json'],
  ['bad.toml', 'repo = [', 'Invalid TOML'],
  ['bad.json', '{"api_token": "do-not-print",', 'Invalid JSON'],
  ['bad.json', '[]', 'object or table'],
  ['bad.toml', 'socketcli = 2026-12-11', 'bad.toml:socketcli'],
  ['bad.json', '{"socketcli":null}', 'bad.json:socketcli'],
  ['bad.toml', 'repo = 3', 'nonempty string at bad.toml:repo'],
  ['bad.json', '{"workspace":"   "}', 'nonempty string at bad.json:workspace'],
  ['bad.json', '{"repo":"team/shop"}', 'without its owner'],
  ['bad.toml', '[socketcli]\nreach=true', 'bad.toml:socketcli.reach'],
  ['bad.json', '{"api-token":"do-not-print"}', 'SOCKET_CLI_API_TOKEN'],
  ['bad.json', '{"__proto__":{"repo":"shop"}}', 'bad.json:__proto__'],
])('reports invalid input in %s', (filename, source, expected) => {
  const convert = () => convertPythonScanConfig(source, filename)
  expect(convert).toThrow(expected)
  expect(convert).not.toThrow(/do-not-print/)
})

it('creates scan defaults once and preserves existing files', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'socket-config-'))
  onTestFinished(() => fs.rm(cwd, { recursive: true, force: true }))
  const input = path.join(cwd, 'settings.toml')
  const output = path.join(cwd, 'socket.json')
  await expect(migratePythonScanConfig(input, cwd)).rejects.toThrow(
    'Config file not found',
  )
  await fs.writeFile(input, Buffer.from([0xff]))
  await expect(migratePythonScanConfig(input, cwd)).rejects.toThrow(
    'Expected UTF-8',
  )
  await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
  await fs.writeFile(input, 'repo = "shop"')
  await expect(migratePythonScanConfig(input, cwd, true)).resolves.toBe(output)
  await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(migratePythonScanConfig(input, cwd)).resolves.toBe(output)
  expect((await readOrDefaultSocketJsonUp(cwd)).defaults?.scan?.create).toEqual(
    { repo: 'shop' },
  )
  await fs.writeFile(input, 'repo = "new"')
  await expect(migratePythonScanConfig(input, cwd)).rejects.toThrow(
    'already exists',
  )
  expect(
    (await readOrDefaultSocketJsonUp(cwd)).defaults?.scan?.create?.repo,
  ).toBe('shop')
})

import { once } from 'node:events'
import { createServer } from 'node:http'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import constants from '../../../../../src/constants.mts'
import { validateSocketJson } from '../../../../json-output-validation.mts'
import { runWithConfig } from '../../../../run-with-config.mts'
import { spawnSocketCli } from '../../../../utils.mts'

describe('socket repository', () => {
  describe('no-interactive mode', () => {
    it('should fail create without org in no-interactive mode: `repository create "cli_donotcreate" --json --no-interactive`', async () => {
      const result = await runWithConfig(
        'repository',
        'create',
        'cli_donotcreate',
        '--json',
        '--no-interactive',
        '--config',
        '{}',
      )
      expect(result.exitCode).toBe(2)

      // Validate JSON error format.
      const jsonResponse = validateSocketJson(result.stdout, result.exitCode)
      expect(jsonResponse.ok).toBe(false)
      if (!jsonResponse.ok) {
        expect(jsonResponse.message).toBeTruthy()
      }
    })

    it('should fail del without org in no-interactive mode: `repository del "cli_donotcreate" --json --no-interactive`', async () => {
      const result = await runWithConfig(
        'repository',
        'del',
        'cli_donotcreate',
        '--json',
        '--no-interactive',
        '--config',
        '{}',
      )
      expect(result.exitCode).toBe(2)

      const jsonResponse = validateSocketJson(result.stdout, result.exitCode)
      expect(jsonResponse.ok).toBe(false)
    })

    it('should fail view without org in no-interactive mode: `repository view "cli_donotcreate" --json --no-interactive`', async () => {
      const result = await runWithConfig(
        'repository',
        'view',
        'cli_donotcreate',
        '--json',
        '--no-interactive',
        '--config',
        '{}',
      )
      expect(result.exitCode).toBe(2)

      const jsonResponse = validateSocketJson(result.stdout, result.exitCode)
      expect(jsonResponse.ok).toBe(false)
    })

    it('should fail list without org in no-interactive mode: `repository list --json --no-interactive`', async () => {
      const result = await runWithConfig(
        'repository',
        'list',
        '--json',
        '--no-interactive',
        '--config',
        '{}',
      )
      expect(result.exitCode).toBe(2)

      const jsonResponse = validateSocketJson(result.stdout, result.exitCode)
      expect(jsonResponse.ok).toBe(false)
    })

    it('should fail update without org in no-interactive mode: `repository update "cli_donotcreate" --homepage evil --json --no-interactive`', async () => {
      const result = await runWithConfig(
        'repository',
        'update',
        'cli_donotcreate',
        '--homepage',
        'evil',
        '--json',
        '--no-interactive',
        '--config',
        '{}',
      )
      expect(result.exitCode).toBe(2)

      const jsonResponse = validateSocketJson(result.stdout, result.exitCode)
      expect(jsonResponse.ok).toBe(false)
    })
  })

  describe('with a rejected token', () => {
    const fakeOrgConfig = '{"defaultOrg": "fake_org", "apiToken": "fake_token"}'
    let requests = 0
    const api = createServer((_request, response) => {
      requests += 1
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: 'Invalid test token' }))
    })

    beforeAll(async () => {
      api.listen(0, '127.0.0.1')
      await once(api, 'listening')
    })

    afterAll(async () => {
      await api[Symbol.asyncDispose]()
    })

    it.each([
      { args: ['cli_donotcreate'], command: 'create' },
      { args: ['cli_donotcreate'], command: 'del' },
      { args: [], command: 'list' },
      { args: ['cli_donotcreate', '--homepage', 'evil'], command: 'update' },
      { args: ['cli_donotcreate'], command: 'view' },
    ])(
      'returns a JSON error for repository $command',
      async ({ args, command }) => {
        const address = api.address()
        if (!address || typeof address === 'string') {
          throw new Error('Expected a local test API port')
        }
        const previousRequests = requests
        const result = await spawnSocketCli(
          constants.binCliPath,
          ['repository', command, ...args, '--json', '--config', fakeOrgConfig],
          {
            env: {
              SOCKET_CLI_API_BASE_URL: `http://127.0.0.1:${address.port}`,
            },
          },
        )
        expect(result.code, result.stdout + result.stderr).toBe(1)
        expect(validateSocketJson(result.stdout, result.code).ok).toBe(false)
        expect(requests, result.stdout + result.stderr).toBeGreaterThan(
          previousRequests,
        )
      },
    )
  })

  describe('invalid repository names', () => {
    it('should fail create with invalid name: `repository create "%$#"`', async () => {
      const result = await runWithConfig('repository', 'create', '%$#')
      expect(result.exitCode).toBe(2)
    })

    it('should fail create with invalid name and json: `repository create "%$#" --json`', async () => {
      const result = await runWithConfig(
        'repository',
        'create',
        '%$#',
        '--json',
      )
      expect(result.exitCode).toBe(2)

      const jsonResponse = validateSocketJson(result.stdout, result.exitCode)
      expect(jsonResponse.ok).toBe(false)
    })
  })
})

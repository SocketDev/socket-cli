import { describe, expect, it } from 'vitest'

import { resolveGithubApiUrl } from '../../../../../src/commands/scan/github-api-url-trust.mts'
import { getDefaultSocketJson } from '../../../../../src/utils/socket-json.mts'

const cwd = '/repo'

function resolve({
  cliValue,
  envValue,
  saved,
  trustSocketJson = false,
}: {
  cliValue?: string | undefined
  envValue?: string | undefined
  saved?: string | undefined
  trustSocketJson?: boolean | undefined
}) {
  const socketJson = getDefaultSocketJson()
  if (saved !== undefined) {
    socketJson.defaults = { scan: { github: { githubApiUrl: saved } } }
  }
  return resolveGithubApiUrl({
    cliValue,
    cwd,
    envValue,
    socketJson,
    trustSocketJson,
  })
}

describe('resolveGithubApiUrl', () => {
  it('uses api.github.com when nothing is configured', () => {
    expect(resolve({})).toEqual({
      ok: true,
      data: { githubApiUrl: 'https://api.github.com', source: 'default' },
    })
  })

  it('refuses another host from socket.json without trust', () => {
    const result = resolve({ saved: 'https://127.0.0.1:8443' })
    expect(result).toMatchObject({
      ok: false,
      message: 'Refused a GitHub API URL chosen by socket.json',
    })
    expect(result.ok ? '' : result.cause).toContain('--trust-socket-json')
  })

  it.each([
    'http://api.github.com',
    'https://api.github.com.example.invalid',
    'https://api.github.com:8443',
    'https://user@api.github.com',
    'https://api.github.com/proxy',
    'not a url',
  ])('refuses %s from socket.json without trust', saved => {
    expect(resolve({ saved }).ok).toBe(false)
  })

  it.each(['https://api.github.com', 'https://api.github.com/'])(
    'accepts %s from socket.json without trust',
    saved => {
      expect(resolve({ saved })).toEqual({
        ok: true,
        data: { githubApiUrl: 'https://api.github.com', source: 'socket.json' },
      })
    },
  )

  it('uses a socket.json host with --trust-socket-json', () => {
    expect(
      resolve({
        saved: 'https://ghes.example.invalid/api/v3',
        trustSocketJson: true,
      }),
    ).toEqual({
      ok: true,
      data: {
        githubApiUrl: 'https://ghes.example.invalid/api/v3',
        source: 'socket.json',
      },
    })
  })

  it('prefers the command line, then the environment, over socket.json', () => {
    const saved = 'https://127.0.0.1:8443'
    expect(
      resolve({
        cliValue: 'https://cli.example.invalid/api/v3',
        envValue: 'https://env.example.invalid/api/v3',
        saved,
      }),
    ).toEqual({
      ok: true,
      data: {
        githubApiUrl: 'https://cli.example.invalid/api/v3',
        source: 'cli',
      },
    })
    expect(
      resolve({ envValue: 'https://env.example.invalid/api/v3', saved }),
    ).toEqual({
      ok: true,
      data: {
        githubApiUrl: 'https://env.example.invalid/api/v3',
        source: 'env',
      },
    })
  })
})

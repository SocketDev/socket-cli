import { pathToFileURL } from 'node:url'

import terminalLink from 'terminal-link'
import { describe, expect, it, vi } from 'vitest'

import {
  fileLink,
  mailtoLink,
  socketDashboardLink,
  socketDevLink,
  socketDocsLink,
  socketPackageLink,
  webLink,
} from '../../../../src/utils/terminal-link.mts'

vi.mock('terminal-link', () => ({
  default: vi.fn((text: string, url: string) => `${text} <${url}>`),
}))

describe('creating terminal links', () => {
  it('links relative and absolute local files with optional display text', () => {
    expect(fileLink('report.json', 'Scan report')).toBe(
      `Scan report <${pathToFileURL('report.json').href}>`,
    )
    expect(fileLink('/tmp/report.json')).toBe(
      `/tmp/report.json <${pathToFileURL('/tmp/report.json').href}>`,
    )
  })

  it('creates mail, dashboard, website, and documentation links', () => {
    expect(mailtoLink('help@socket.dev', 'Contact support')).toBe(
      'Contact support <mailto:help@socket.dev>',
    )
    expect(socketDashboardLink('org/acme/alerts')).toBe(
      'https://socket.dev/dashboard/org/acme/alerts <https://socket.dev/dashboard/org/acme/alerts>',
    )
    expect(socketDashboardLink('/org/acme', 'Organization')).toContain(
      'Organization <https://socket.dev/dashboard/org/acme>',
    )
    expect(socketDevLink()).toContain('Socket.dev <https://socket.dev>')
    expect(socketDevLink('Pricing', '/pricing')).toBe(
      'Pricing <https://socket.dev/pricing>',
    )
    expect(socketDocsLink('docs/api-keys', 'API keys')).toBe(
      'API keys <https://docs.socket.dev/docs/api-keys>',
    )
  })

  it('selects package overview or file URLs based on the supplied version path', () => {
    expect(socketPackageLink('npm', 'react')).toBe(
      'https://socket.dev/npm/package/react <https://socket.dev/npm/package/react>',
    )
    expect(socketPackageLink('npm', 'react', '18.2.0', 'React 18')).toBe(
      'React 18 <https://socket.dev/npm/package/react/overview/18.2.0>',
    )
    expect(socketPackageLink('npm', '@scope/pkg', 'files/1.0/a.js')).toContain(
      'https://socket.dev/npm/package/@scope/pkg/files/1.0/a.js',
    )
    expect(webLink('https://example.test', 'Example')).toBe(
      'Example <https://example.test>',
    )
    expect(terminalLink).toHaveBeenCalled()
  })
})

it('cleans the link name and target before encoding the link', () => {
  const control = '\x1b_example\x1b\\'
  expect(
    webLink('https://example.test' + control + '\n', 'Example' + control),
  ).toBe('Example <https://example.test>')
})

it('preserves special characters in the destination of a file link', () => {
  const file = 'report #%\n.json'
  expect(fileLink(file, 'Report')).toBe(`Report <${pathToFileURL(file).href}>`)
})

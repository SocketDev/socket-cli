import { afterEach, expect, it, vi } from 'vitest'

import { outputThreatFeed } from '../../../../../src/commands/threat-feed/output-threat-feed.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { showNativeTable } from '../../../../../src/sea/opentui.mts'

const table = vi.hoisted(() => vi.fn<typeof showNativeTable>())
vi.mock('../../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: (use: (ui: { showNativeTable: typeof table }) => unknown) =>
    use({ showNativeTable: table }),
}))

const results = ['first', 'second'].map((name, id) => ({
  createdAt: '2026-01-01',
  description: `Threat in ${name}`,
  id,
  locationHtmlUrl: 'https://example.com/advisory',
  packageHtmlUrl: 'https://example.com/pkg',
  purl: `pkg:npm/${name}@1.0.0`,
  removedAt: null,
  threatType: 'mal',
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('prints the selected threat details and stays quiet on cancel', async () => {
  vi.stubEnv('SOCKET_SEA_BUILD', 'true')
  for (const key of ['stdin', 'stdout'] as const) {
    const tty = Object.create(process[key], { isTTY: { value: true } })
    vi.spyOn(process, key, 'get').mockReturnValue(tty)
  }
  const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
  const result = { ok: true as const, data: { nextPage: '', results } }
  table.mockResolvedValueOnce(1).mockResolvedValueOnce(undefined)

  await outputThreatFeed(result, 'text')
  const details = table.mock.calls[0]![3](1)
  expect(details).toContain('Name:         second')
  expect(details).toContain('Description:  Threat in second')
  expect(log).toHaveBeenCalledWith(`Last selection:\n${details}`)

  log.mockClear()
  await outputThreatFeed(result, 'text')
  expect(log).not.toHaveBeenCalled()
})

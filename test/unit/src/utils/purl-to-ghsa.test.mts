import { expect, it, vi } from 'vitest'

import { convertPurlToGhsas } from '../../../../src/utils/purl-to-ghsa.mts'

const { cacheFetch, listGlobalAdvisories, paginate } = vi.hoisted(() => ({
  cacheFetch: vi.fn((_key: string, fetcher: () => Promise<unknown>) =>
    fetcher(),
  ),
  listGlobalAdvisories: vi.fn(),
  paginate: vi.fn(),
}))

vi.mock('../../../../src/utils/github.mts', () => ({
  cacheFetch,
  getOctokit: () => ({
    paginate,
    rest: { securityAdvisories: { listGlobalAdvisories } },
  }),
}))

it.each([
  ['bad', 'Invalid PURL format: bad'],
  ['pkg:generic/widget@1', 'Unsupported PURL ecosystem: generic'],
])('explains why an advisory lookup cannot use %s', async (purl, message) => {
  await expect(convertPurlToGhsas(purl)).resolves.toEqual({
    ok: false,
    message,
  })
})

it.each([
  ['pkg:npm/%40example/widget@1.2.3', '@example/widget@1.2.3'],
  ['pkg:maven/com.example/widget@1.2.3', 'com.example:widget@1.2.3'],
  ['pkg:golang/example.com/demo/widget', 'example.com/demo/widget'],
])('uses the full package coordinate for %s', async (purl, affects) => {
  paginate.mockResolvedValue([
    { ghsa_id: 'one' },
    { ghsa_id: 'two' },
    { ghsa_id: 'one' },
  ])
  await expect(convertPurlToGhsas(purl)).resolves.toEqual({
    ok: true,
    data: ['one', 'two'],
  })
  expect(paginate).toHaveBeenLastCalledWith(
    listGlobalAdvisories,
    expect.objectContaining({ affects, per_page: 100 }),
  )
  expect(cacheFetch.mock.lastCall?.[0]).toMatch(
    /^purl-to-ghsa-v2-[a-f0-9]{64}$/,
  )
})

it('keeps advisory caches separate for packages with the same bare name', async () => {
  paginate.mockResolvedValue([])
  await convertPurlToGhsas('pkg:npm/%40team-one/widget')
  const first = cacheFetch.mock.lastCall?.[0]
  await convertPurlToGhsas('pkg:npm/%40team-two/widget')
  expect(cacheFetch.mock.lastCall?.[0]).not.toBe(first)
})

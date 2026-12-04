import { describe, expect, it } from 'vitest'

import {
  createSocketFixBranchParser,
  genericSocketFixBranchParser,
  getSocketFixBranchName,
  getSocketFixBranchPattern,
  getSocketFixCommitMessage,
  getSocketFixPullRequestBody,
  getSocketFixPullRequestTitle,
} from '../../../../../src/commands/fix/git.mts'

const details = {
  summary: 'Package command can execute injected payloads',
  severity: 'high',
  vulnerabilities: {
    nodes: [
      { package: { name: 'left-pad', ecosystem: 'npm' } },
      { package: { name: 'left-pad', ecosystem: 'npm' } },
      { package: { name: 'right-pad', ecosystem: 'npm' } },
    ],
  },
}

describe('Socket fix branch and pull request metadata', () => {
  it('parses generic and GHSA-specific fix branches without matching extra path segments', () => {
    expect(getSocketFixBranchName('GHSA-abcd-1234-efgh')).toBe(
      'socket/fix/GHSA-abcd-1234-efgh',
    )
    expect(
      getSocketFixBranchPattern('GHSA-abcd-1234-efgh').test(
        'socket/fix/GHSA-abcd-1234-efgh',
      ),
    ).toBe(true)
    expect(
      createSocketFixBranchParser('GHSA-abcd-1234-efgh')(
        'socket/fix/GHSA-abcd-1234-efgh',
      ),
    ).toEqual({
      ghsaId: 'GHSA-abcd-1234-efgh',
    })
    expect(
      createSocketFixBranchParser('GHSA-abcd-1234-efgh')(
        'socket/fix/GHSA-other-0000-0000',
      ),
    ).toBeUndefined()
    expect(
      genericSocketFixBranchParser('feature/socket/fix/GHSA-abcd-1234-efgh'),
    ).toBeUndefined()
  })

  it('formats commit messages with and without the vulnerability summary', () => {
    expect(getSocketFixCommitMessage('GHSA-abcd-1234-efgh')).toBe(
      'fix: GHSA-abcd-1234-efgh',
    )
    expect(getSocketFixCommitMessage('GHSA-abcd-1234-efgh', details)).toBe(
      'fix: GHSA-abcd-1234-efgh - Package command can execute injected payloads',
    )
    expect(
      getSocketFixCommitMessage('GHSA-abcd-1234-efgh', {
        ...details,
        summary: '',
      }),
    ).toBe('fix: GHSA-abcd-1234-efgh')
  })

  it('renders single and grouped pull request descriptions with deduplicated packages', () => {
    const single = getSocketFixPullRequestBody(
      ['GHSA-abcd-1234-efgh'],
      new Map([['GHSA-abcd-1234-efgh', details]]),
    )
    expect(single).toContain('**Severity:** high')
    expect(single).toContain(
      '**Affected Packages:** left-pad (npm) and right-pad (npm)',
    )
    expect(getSocketFixPullRequestBody(['GHSA-abcd-1234-efgh'])).toContain(
      '[GHSA-abcd-1234-efgh](https://github.com/advisories/GHSA-abcd-1234-efgh)',
    )

    const grouped = getSocketFixPullRequestBody(
      ['GHSA-abcd-1234-efgh', 'GHSA-ffff-0000-1111'],
      new Map([['GHSA-abcd-1234-efgh', details]]),
    )
    expect(grouped).toContain('fixes for 2 GHSAs')
    expect(grouped).toContain('- [GHSA-abcd-1234-efgh]')
    expect(grouped).toContain(
      'Package command can execute injected payloads (left-pad (npm) and right-pad (npm))',
    )
    expect(grouped).toContain('- [GHSA-ffff-0000-1111]')
  })

  it('uses singular and plural pull request titles', () => {
    expect(getSocketFixPullRequestTitle(['GHSA-abcd-1234-efgh'])).toBe(
      'Fix for GHSA-abcd-1234-efgh',
    )
    expect(getSocketFixPullRequestTitle(['GHSA-a', 'GHSA-b'])).toBe(
      'Fixes for 2 GHSAs',
    )
  })
})

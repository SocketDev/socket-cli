import { expect, it } from 'vitest'

import { generateChangelogSection } from '../../../../scripts/release/changelog.mts'
import { parseConventionalCommit } from '../../../../scripts/release/version.mts'

it('groups API syncs and skips repeated fixes and badge edits', () => {
  const subjects = [
    'docs(cli): explain scan setup',
    'feat(scan): scan multiple folders',
    'ci: lock release tools',
    'fix(ci): scope workflow permissions',
    'test: expand coverage',
    'perf: speed up package lookup',
    'revert: restore a tool option',
    'perf(ci): speed up workflow lint',
    'revert(workflows): restore the old job',
    'revert: "ci: lock release tools"',
    'revert: revert "perf(ci): cache workflow tools"',
    'fix(openapi): sync API contracts (#100)',
    'fix(openapi): refresh API contracts (#99)',
    'feat: update README coverage badge (#98)',
    'chore(deps): update test tools (#97)',
    'fix(release): format release notes (#96)',
    'fix(scan): handle empty scans (#95)',
    'fix(scan): handle empty scans (#94)',
    'fix(openapi): preserve declared SDK fields (#93)',
    'refactor(cli)!: remove the old argument (#92)',
  ]
  const commits = subjects.map(
    subject => parseConventionalCommit('abc123', subject, '')!,
  )
  expect(generateChangelogSection({ commits, heading: '## [1.2.3]' })).toBe(
    [
      '## [1.2.3]',
      '',
      '- fix(openapi): update the Socket API contracts.',
      '- fix(scan): handle empty scans (#95)',
      '- fix(openapi): preserve declared SDK fields (#93)',
      '- feat(scan): scan multiple folders',
      '- perf: speed up package lookup',
      '- revert: restore a tool option',
      '- docs(cli): explain scan setup',
      '- refactor(cli)!: remove the old argument (#92)',
    ].join('\n'),
  )
})

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const id = '00000000-1111-2222-3333-444444444444'

function runTrial(scenario: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mac-notary-'))
  try {
    const pkg = path.join(dir, 'package')
    mkdirSync(pkg)
    writeFileSync(path.join(pkg, 'socket'), 'fixture')
    const sourceSha256 = 'a'.repeat(64)
    const openTui = {
      id: 'opentui',
      file: 'dist/opentui/libopentui.dylib',
      sha256: scenario === 'opentui-digest' ? 'invalid' : 'b'.repeat(64),
      teamId: scenario === 'opentui-team' ? 'OTHERTEAM1' : 'ABCDEFGHIJ',
    }
    writeFileSync(
      path.join(pkg, 'manifest.json'),
      JSON.stringify({
        payloads: [
          {
            id: 'socket-vfs',
            sha256:
              scenario === 'different-manifest' ? 'c'.repeat(64) : sourceSha256,
          },
          ...(scenario === 'old-artifact' ? [] : [openTui]),
        ],
      }),
    )
    writeFileSync(
      path.join(pkg, 'signing.json'),
      JSON.stringify({
        mode: 'developer-id',
        sourceSha256,
        stagedSha256: createHash('sha256')
          .update(scenario === 'digest' ? 'old' : 'fixture')
          .digest('hex'),
      }),
    )
    const file = path.join(dir, 'fixture.tgz')
    execFileSync('tar', ['-czf', file, 'package'], { cwd: dir })
    function fake(name: string, body: string) {
      writeFileSync(path.join(dir, name), '#!/bin/bash\nset -eu\n' + body, {
        mode: 0o700,
      })
    }
    fake(
      'codesign',
      `case "$*" in
  '--verify --strict socket') ;;
  '--display --verbose=4 socket')
    echo 'Authority=Developer ID Application: Fixture' >&2
    echo 'TeamIdentifier=ABCDEFGHIJ' >&2 ;;
  '--verify --strict --check-notarization socket')
    jq -e '.status == "Accepted"' status.json >/dev/null
    jq -e '.status == "Accepted"' log.json >/dev/null
    [[ $SCENARIO != missing-ticket ]] ;;
  *) exit 1 ;;
esac`,
    )
    fake('ditto', 'cp socket socket.zip')
    fake(
      'xcrun',
      `[[ $1 == notarytool ]]
case "$2" in
  submit) echo '{"id":"${id}"}' ;;
  wait)
    [[ $3 == '${id}' && $4 == --timeout && $5 == 20m && $SCENARIO != timeout ]] || exit 1
    echo '{"id":"${id}","status":"Accepted"}' ;;
  log)
    verdict=Accepted
    if [[ $SCENARIO == rejected ]]; then verdict=Invalid; fi
    sha=$(shasum -a 256 socket.zip | awk '{print $1}')
    if [[ $SCENARIO == mismatch ]]; then sha=wrong; fi
    printf '{"jobId":"${id}","status":"%s","sha256":"%s"}' "$verdict" "$sha" ;;
  *) exit 1 ;;
esac`,
    )
    fake('xattr', 'exit 1')
    fake('spctl', 'exit 1')
    const summary = path.join(dir, 'summary')
    writeFileSync(summary, '')
    const result = spawnSync(
      'bash',
      ['.github/scripts/notarize-macos.sh', file],
      {
        encoding: 'utf8',
        env: {
          PATH: dir + path.delimiter + process.env['PATH'],
          RUNNER_TEMP: dir,
          GITHUB_STEP_SUMMARY: summary,
          APPLE_ID: 'fixture@example.invalid',
          APPLE_TEAM_ID: 'ABCDEFGHIJ',
          APPLE_APP_SPECIFIC_PASSWORD:
            scenario === 'missing' ? '' : 'never-print',
          SCENARIO: scenario,
        },
      },
    )
    const receipt = readFileSync(summary, 'utf8')
    expect(result.stdout + result.stderr + receipt).not.toContain('never-print')
    return { ...result, receipt }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')(
  'Mac release checks with fake Apple tools',
  () => {
    it('records the verdict and verifies the executable’s online ticket', () => {
      const result = runTrial('accepted')
      expect(result.status, result.stderr).toBe(0)
      expect(result.receipt).toContain(id)
      expect(result.receipt).toContain('"status":"Accepted"')
      expect(result.receipt).toContain('Apple notarization ticket verified')
    })

    it.each([
      'old-artifact',
      'opentui-team',
      'opentui-digest',
      'different-manifest',
    ])('rejects %s before submitting to Apple', scenario => {
      const result = runTrial(scenario)
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Prepare a new RC')
      expect(result.receipt).toBe('')
    })

    it.each([
      ['missing', 'Set APPLE_APP_SPECIFIC_PASSWORD'],
      ['digest', 'signing receipt'],
      ['timeout', 'wait failed'],
      ['mismatch', 'did not accept this exact archive'],
      ['rejected', 'did not accept this exact archive'],
      ['missing-ticket', 'Could not verify the Apple notarization ticket'],
    ])('stops on %s', (scenario, error) => {
      const result = runTrial(scenario)
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain(error)
      expect(result.receipt).not.toContain('Apple notarization ticket verified')
      if (scenario === 'timeout' || scenario === 'rejected') {
        expect(result.receipt).toContain(id)
      }
    })
  },
)

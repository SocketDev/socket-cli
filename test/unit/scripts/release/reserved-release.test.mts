import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, it } from 'vitest'

const script = fileURLToPath(
  new URL('../../../../.github/scripts/reserved-release.mts', import.meta.url),
)
const sha = '1'.repeat(40)
const receipt = `45:${'b'.repeat(64)}`

const fixture = `
  import childProcess from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';

  childProcess.execFileSync = (file, args) => {
    if (file === 'git' && args[0] === 'ls-remote') {
      return "${sha}\\trefs/tags/v1.2.3\\n";
    }
    if (file === 'gh' && args[0] === 'api') {
      if (args[1].includes('/actions/workflows/')) {
        return JSON.stringify({
          workflow_runs: [{ id: 12, run_attempt: 1, conclusion: 'failure' }],
        });
      }
      if (args[1].includes('/actions/runs/12/attempts/1/jobs')) {
        return JSON.stringify({
          jobs: [{
            id: 34,
            name: 'Mark and stage',
            steps: [{ name: 'Reserve release tags once', conclusion: 'success' }],
          }],
        });
      }
    }
    throw new Error('Unexpected fixture command: ' + file + ' ' + args.join(' '));
  };
  syncBuiltinESMExports();

  globalThis.fetch = async url => {
    if (url !== 'https://api.github.com/repos/example/cli/actions/jobs/34/logs') {
      throw new Error('Unexpected fixture URL: ' + url);
    }
    const lines = [
      'env:',
      '  PUBLISHED_SHA: ${sha}',
      '  VERSION: 1.2.3',
      '  NATIVE_VERSION: ',
      '##[endgroup]',
      'env:',
      '  ROOT_RECEIPT: ${receipt}',
      '  NATIVE_ROOT_RECEIPT: ',
      '##[endgroup]',
    ];
    return new Response(lines.map(line =>
      '2026-01-01T00:00:00.000Z ' + line
    ).join('\\r\\n'));
  };
`

it.each([true, false])(
  'reuses the original staging receipt only when it matches (match: %s)',
  matches => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'socket-release-retry-'))
    const output = path.join(cwd, 'output')
    try {
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          `data:text/javascript,${encodeURIComponent(fixture)}`,
          script,
        ],
        {
          cwd,
          encoding: 'utf8',
          env: {
            ...process.env,
            EXPECTED_ROOT: matches ? receipt : `46:${'b'.repeat(64)}`,
            EXPECTED_SHA: sha,
            GITHUB_OUTPUT: output,
            GITHUB_REPOSITORY: 'example/cli',
            GITHUB_RUN_ID: '12',
            GH_TOKEN: 'fixture',
            NATIVE_VERSION: '',
            VERSION: '1.2.3',
          },
          timeout: 10_000,
        },
      )
      if (!matches) {
        expect(result.status).toBe(1)
        expect(result.stderr).toContain(
          'A rerun must use the original verified uploads.',
        )
        return
      }
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(output, 'utf8')).toBe(
        `run=12\nreceipt=${receipt}\nlauncher=\nplatforms={}\n`,
      )
    } finally {
      rmSync(cwd, { force: true, recursive: true })
    }
  },
)

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { expect, it, onTestFinished } from 'vitest'
import which from 'which'

const archive = 'node-v27.0.0-linux-x64.tar.xz'

const needsShellTools =
  process.platform === 'win32' || !which.sync('jq', { nothrow: true })

async function setupFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'release-tools-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'scripts/setup'), { recursive: true })
  await mkdir(path.join(root, 'src/sea'), { recursive: true })
  await mkdir(path.join(root, '.config'))
  const script = path.join(root, 'scripts/setup/release-tools.sh')
  await copyFile('scripts/setup/release-tools.sh', script)
  await writeFile(path.join(root, 'getconf'), '#!/bin/sh\nexit 0\n', {
    mode: 0o755,
  })
  await writeFile(path.join(root, 'src/sea/.node-version'), '27.0.0\n')
  const env = {
    ...process.env,
    PATH: `${root}${path.delimiter}${process.env['PATH']}`,
    RUNNER_ARCH: 'X64',
    RUNNER_OS: 'Linux',
    RUNNER_TEMP: root,
  }
  return { env, root, script }
}

it.skipIf(needsShellTools).each([
  { pin: undefined, error: 'Missing or invalid SHA-256 pin' },
  { pin: 'bad', error: 'Missing or invalid SHA-256 pin' },
  { pin: 'a'.repeat(64), error: 'FAILED' },
])('stops release setup for a bad Node pin ($pin)', async ({ error, pin }) => {
  const { env, root, script } = await setupFixture()
  await writeFile(
    path.join(root, '.config/release-tools.json'),
    JSON.stringify({
      node: { [archive]: pin },
      npm: { version: '11.0.0' },
      pnpm: { version: '12.0.0' },
    }),
  )
  await writeFile(
    path.join(root, 'curl'),
    `#!/bin/sh
echo "$2"
printf 'wrong bytes' > "$4"
`,
    { mode: 0o755 },
  )
  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env,
  })
  const output = result.stdout + result.stderr
  expect(result.status).toBe(1)
  expect(output).toContain(archive)
  expect(output).toContain(error)
  expect(output).not.toContain('SHASUMS256.txt')
  if (error.startsWith('Missing')) {
    expect(output).not.toContain('https://')
  }
})

const fixtureArchive = 'fixture Node archive'
const fixturePin = createHash('sha256').update(fixtureArchive).digest('hex')

it.skipIf(needsShellTools).each([
  {
    name: 'uses the workflow pin for a legacy release',
    node: undefined,
    fallback: { [archive]: fixturePin },
    status: 42,
    output: 'verified archive reached extraction',
  },
  {
    name: 'rejects a legacy release without a pin for its exact archive',
    node: undefined,
    fallback: { 'some-other-archive.tar.xz': fixturePin },
    status: 1,
    output: 'Missing or invalid SHA-256 pin',
  },
  {
    name: 'rejects an invalid pin in the release manifest even with a fallback',
    node: { [archive]: 'invalid' },
    fallback: { [archive]: fixturePin },
    status: 1,
    output: 'Missing or invalid SHA-256 pin',
  },
])('$name', async ({ fallback, node, output, status }) => {
  const { env, root, script } = await setupFixture()
  await writeFile(
    path.join(root, '.config/release-tools.json'),
    JSON.stringify({
      node,
      npm: { version: '11.0.0' },
      pnpm: { version: '12.0.0' },
    }),
  )
  const fallbackFile = path.join(root, 'workflow-release-tools.json')
  await writeFile(fallbackFile, JSON.stringify({ node: fallback }))
  await writeFile(
    path.join(root, 'curl'),
    `#!/bin/sh
printf '%s' '${fixtureArchive}' > "$4"
`,
    { mode: 0o755 },
  )
  await writeFile(
    path.join(root, 'tar'),
    '#!/bin/sh\necho verified archive reached extraction\nexit 42\n',
    { mode: 0o755 },
  )
  const result = spawnSync(
    'bash',
    [script, '--fallback-node-pins', fallbackFile],
    {
      encoding: 'utf8',
      env,
    },
  )
  expect(result.status).toBe(status)
  expect(result.stdout + result.stderr).toContain(output)
})

// A successful download reaches the fake tar command, which exits with 42.
it.skipIf(needsShellTools).each([
  // Case, curl exit, HTTP response, failures, setup exit, retry delays.
  ['retries a reset', 35, 0, 1, 42, [1]],
  ['retries a busy server', 22, 503, 1, 42, [1]],
  ['stops after three retries', 35, 0, 5, 35, [1, 2, 4]],
  ['rejects a missing asset', 22, 404, 1, 22, []],
  ['rejects a bad certificate', 60, 0, 1, 60, []],
  ['rejects a bad checksum', 0, 200, 1, 1, []],
] as const)(
  '%s when fetching pnpm',
  async (_name, code, http, failures, status, waits) => {
    const { env, root, script } = await setupFixture()
    await writeFile(
      path.join(root, '.config/release-tools.json'),
      JSON.stringify({
        npm: { version: '11.0.0' },
        pnpm: { version: '12.0.0', 'linux-x64': fixturePin },
      }),
    )
    await writeFile(path.join(root, 'sleep'), '#!/bin/sh\necho "wait $1"\n', {
      mode: 0o755,
    })
    await writeFile(path.join(root, 'tar'), '#!/bin/sh\nexit 42\n', {
      mode: 0o755,
    })
    await writeFile(
      path.join(root, 'curl'),
      `#!/bin/sh
echo "$2" >> "$RUNNER_TEMP/attempts"
if [ "$(wc -l < "$RUNNER_TEMP/attempts")" -le ${failures} ]; then
  printf 'partial bytes' > "$4"
  printf '${http}'
  exit ${code}
fi
printf '%s' '${fixtureArchive}' > "$4"
printf 200
`,
      { mode: 0o755 },
    )
    const result = spawnSync('bash', [script, '--keep-node'], {
      encoding: 'utf8',
      env,
    })
    const attempts = await readFile(path.join(root, 'attempts'), 'utf8')
    expect(attempts.match(/pnpm-linux-x64\.tar\.gz/g)).toHaveLength(
      waits.length + 1,
    )
    expect(result.stdout.match(/wait \d+/g) ?? []).toEqual(
      waits.map(n => `wait ${n}`),
    )
    expect(result.status).toBe(status)
  },
)

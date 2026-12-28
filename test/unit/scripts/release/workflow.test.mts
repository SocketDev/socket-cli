import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import semver from 'semver'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { npmDistTagForRelease } from '../../../../scripts/release/validate-npm-policy.mts'
import {
  SEA_RELEASE_POLICY,
  matchesReleasePolicy,
} from '../../../../src/sea/version.mts'

interface ReleaseStep {
  id?: string
  if?: string
  env?: Record<string, string>
  name?: string
  run?: string
  uses?: string
}

interface ReleaseJob {
  env?: Record<string, string>
  environment?: string
  if?: string
  needs?: string | string[]
  permissions: Record<string, string>
  steps: ReleaseStep[]
}

interface ReleaseWorkflow {
  env: Record<string, string>
  concurrency: { group: string; 'cancel-in-progress': boolean }
  jobs: {
    attest: ReleaseJob
    notarize: ReleaseJob & { environment: string }
    'native-packages': ReleaseJob
    rehearse: ReleaseJob
    prepare: ReleaseJob
    'release-pr': ReleaseJob
    verify: {
      if: string
      environment?: string
      outputs: { sha: string }
      permissions: Record<string, string>
      steps: ReleaseStep[]
    }
    publish: ReleaseJob & {
      environment: string
      env: Record<string, string>
      if: string
      permissions: Record<string, string>
      steps: ReleaseStep[]
    }
  }
  on: { workflow_dispatch: { inputs: Record<string, { default: unknown }> } }
}

const workflow = parse(
  readFileSync(
    new URL('../../../../.github/workflows/publish-npm.yml', import.meta.url),
    'utf8',
  ),
) as ReleaseWorkflow
const stablePackCommand = 'bash scripts/release/pack-stable-npm.sh'
const stablePackScript = readFileSync(
  new URL('../../../../scripts/release/pack-stable-npm.sh', import.meta.url),
  'utf8',
)
const githubReleaseWorkflow = parse(
  readFileSync(
    new URL(
      '../../../../.github/workflows/release-github.yml',
      import.meta.url,
    ),
    'utf8',
  ),
) as { jobs: { release: { steps: ReleaseStep[] } } }

function releaseTarballName(name: string, version: string): string {
  return `${name.replace(/^@/u, '').replace('/', '-')}-${version}.tgz`
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

describe('v1 release workflow contract', () => {
  it('mints the release App token only in the job that installs nothing', () => {
    const mintingJobs = Object.entries(workflow.jobs)
      .filter(({ 1: job }) =>
        job.steps.some(
          step => step.run === 'node scripts/release/mint-app-token.mjs',
        ),
      )
      .map(({ 0: name }) => name)
    expect(mintingJobs).toEqual(['release-pr'])
    const mint = workflow.jobs['release-pr'].steps.find(
      step => step.run === 'node scripts/release/mint-app-token.mjs',
    )
    expect(mint?.env).toMatchObject({
      PERMISSIONS: '{"contents":"write","pull_requests":"write"}',
      REPOSITORIES: '${{ github.event.repository.name }}',
    })
    const releasePrCommands = workflow.jobs['release-pr'].steps
      .map(step => step.run ?? '')
      .join('\n')
    expect(releasePrCommands).not.toMatch(
      /^\s*(?:(?:command|exec)\s+)?(?:pnpm|npm|npx|corepack)(?:\s|$)/mu,
    )
  })

  it('never writes to the release line from the workflow', () => {
    const scripts = Object.values(workflow.jobs)
      .flatMap(job => job.steps)
      .map(step => step.run ?? '')
    expect(scripts.join('\n')).not.toMatch(/promote\.mts|git push/)
    expect(Object.keys(workflow.jobs).sort()).toEqual([
      'attest',
      'native-packages',
      'notarize',
      'paired-build-failure',
      'prepare',
      'publish',
      'rehearse',
      'release-pr',
      'verify',
    ])
  })

  it('routes each mode to its own jobs and keeps dry runs write-free', () => {
    expect(workflow.on.workflow_dispatch.inputs['mode']?.default).toBe(
      'publish',
    )
    expect(workflow.jobs.verify.if).toBe(
      "${{ inputs.mode == 'publish' || (inputs.mode == 'notarize-macos' && github.repository == 'SocketDev/socket-cli' && github.ref == 'refs/heads/v1.x') }}",
    )
    expect(workflow.jobs.prepare.if).toBe("${{ inputs.mode == 'release-pr' }}")
    expect(workflow.jobs['release-pr'].if).toBe(
      "${{ inputs.mode == 'release-pr' && inputs.dry-run == false && needs.prepare.outputs.already-prepared != 'true' }}",
    )
    expect(workflow.jobs.prepare.permissions).toEqual({ contents: 'read' })
  })

  it('only sends the verified Mac package to Apple from the protected job', () => {
    const { notarize, publish, verify } = workflow.jobs
    expect(notarize.environment).toBe('publish-npm')
    expect(notarize.permissions).toEqual({ actions: 'read', contents: 'read' })
    expect(notarize.if).toContain('!inputs.dry-run')
    expect(notarize.if).toContain("github.ref == 'refs/heads/v1.x'")
    expect(notarize.if).toContain("needs.verify.outputs.native-version != ''")
    expect(notarize.if).toContain("needs.verify.outputs.artifact-run != ''")
    expect(
      notarize.steps.find(step => step.env?.ROOT_RECEIPT)?.env,
    ).toMatchObject({
      ROOT_RECEIPT:
        '${{ fromJSON(needs.verify.outputs.platforms || toJSON(needs.native-packages.outputs)).darwin-arm64 }}',
      ROOT_ARTIFACT: 'native-darwin-arm64',
      ARTIFACT_RUN: '${{ needs.verify.outputs.artifact-run || github.run_id }}',
    })
    expect(publish).toHaveProperty(
      'needs',
      expect.arrayContaining(['notarize']),
    )
    expect(workflow.env['RELEASE_LANE']).toContain(
      "inputs.mode == 'notarize-macos' && 'v2-rc'",
    )
    for (const name of [
      'Find the original release artifacts for a retry',
      'Verify next native RC against v1.x, npm, and reserved tags',
      'Refuse an already-published version',
    ]) {
      expect(verify.steps.find(step => step.name === name)?.if).toContain(
        "inputs.mode == 'publish'",
      )
    }
  })

  it.each([
    {
      entry: 'native-sequence.mts',
      job: workflow.jobs.verify,
      exportName: 'verifyNativeSequence',
      step: workflow.jobs.verify.steps.find(
        item =>
          item.name ===
          'Verify next native RC against v1.x, npm, and reserved tags',
      ),
      shell:
        'node() { command node --input-type=module -e "$IMPORT_CHECK" "$PWD/scripts/release/$ENTRY"; }',
    },
    {
      entry: 'native-assets.mts',
      job: workflow.jobs.publish,
      exportName: 'prepare',
      step: workflow.jobs.publish.steps.find(
        item =>
          item.name ===
          'Extract native binaries from the verified npm packages',
      ),
      shell:
        'node() { command node --input-type=module -e "$IMPORT_CHECK" "$1"; }',
    },
  ])(
    'loads $entry with only the files downloaded for its job',
    ({ entry, exportName, job, shell, step }) => {
      const directory = mkdtempSync(path.join(tmpdir(), 'release-imports-'))
      try {
        const fakeGh = `gh() {
        [[ "$1" == api && "$2" == "repos/SocketDev/socket-cli/contents/"*"?"ref=workflow ]]
        local file="\${2%?ref=workflow}"
        cat "$SOURCE_ROOT/\${file#repos/SocketDev/socket-cli/contents/}"
      }`
        const loader = job.steps.find(item => item.env?.['WORKFLOW_FILES'])!
        expect(job.steps.indexOf(loader)).toBeLessThan(job.steps.indexOf(step!))
        const result = spawnSync(
          'bash',
          ['-c', [fakeGh, loader.run, shell, step!.run].join('\n')],
          {
            cwd: directory,
            env: {
              ...process.env,
              ENTRY: entry,
              EXPORTED_FUNCTION: exportName,
              GITHUB_REPOSITORY: 'SocketDev/socket-cli',
              GITHUB_WORKFLOW_SHA: 'workflow',
              IMPORT_CHECK:
                'import { pathToFileURL } from "node:url"; const module = await import(pathToFileURL(process.argv[1]).href); if (typeof module[process.env.EXPORTED_FUNCTION] !== "function") process.exit(1)',
              NATIVE_VERSION: '2.1.1-rc.3',
              RELEASE_SCRIPT_ROOT: directory,
              RESERVED_SHA: '',
              RUNNER_TEMP: directory,
              WORKFLOW_FILES: loader.env!['WORKFLOW_FILES'],
              SOURCE_ROOT: fileURLToPath(
                new URL('../../../../', import.meta.url),
              ),
            },
            encoding: 'utf8',
          },
        )
        expect(result.status, result.stderr).toBe(0)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  it('loads each job’s workflow scripts with the same pinned downloader', () => {
    const { attest, notarize, publish, rehearse, verify } = workflow.jobs
    const jobs = [verify, rehearse, notarize, publish]
    const loaders = jobs.map(job =>
      job.steps.find(step => step.env?.['WORKFLOW_FILES']),
    )
    for (const loader of loaders) {
      expect(loader?.run).toBe(loaders[0]?.run)
      expect(loader?.run).toContain('?ref=$GITHUB_WORKFLOW_SHA')
      expect(loader?.run).toContain('"$RUNNER_TEMP/$file"')
    }
    expect(attest.env?.['RELEASE_SCRIPT_ROOT']).toBe('${{ github.workspace }}')
    expect(attest.steps.some(step => step.env?.['WORKFLOW_FILES'])).toBe(false)
    expect(attest.steps[0]?.env?.['CHECKOUT_REF']).toBe(
      '${{ github.workflow_sha }}',
    )
    expect(publish.env['RELEASE_SCRIPT_ROOT']).toBeUndefined()
    const finalizer = githubReleaseWorkflow.jobs.release.steps.find(
      step =>
        step.name === 'Check each npm package against the reserved commit',
    )
    expect(finalizer?.run).toContain(
      'git archive "$GITHUB_WORKFLOW_SHA" scripts/release/{packages,provenance,native-assets}.mts',
    )
  })

  it('includes every local import in each workflow script list', () => {
    const root = new URL('../../../../', import.meta.url)
    for (const job of Object.values(workflow.jobs)) {
      const manifest = job.steps.find(step => step.env?.['WORKFLOW_FILES'])
        ?.env?.['WORKFLOW_FILES']
      if (!manifest) {
        continue
      }
      const files = manifest.trim().split(/\s+/u)
      expect(new Set(files).size).toBe(files.length)
      for (const file of files) {
        if (!file.endsWith('.mts')) {
          continue
        }
        const source = readFileSync(new URL(file, root), 'utf8')
        for (const [, specifier] of source.matchAll(
          /\bfrom\s+['"](\.[^'"]+)['"]/gu,
        )) {
          const dependency = path.posix.normalize(
            path.posix.join(path.posix.dirname(file), specifier!),
          )
          expect(files, `${file} imports ${dependency}`).toContain(dependency)
        }
      }
    }
  })

  it.each([false, true])(
    'restores the workspace after staging a stable release (pack failure: %s)',
    { skip: process.platform === 'win32', timeout: 30_000 },
    failPack => {
      const root = fileURLToPath(new URL('../../../../', import.meta.url))
      const step = workflow.jobs.verify.steps.find(
        item => item.name === 'Build, pack, and smoke test stable packages',
      )
      expect(step?.run).toBe(stablePackCommand)
      const cwd = mkdtempSync(path.join(tmpdir(), 'stable-release-readme-'))
      const version = '1.2.3'
      try {
        writeFileSync(
          path.join(cwd, 'package.json'),
          JSON.stringify({
            name: 'socket',
            version: '0.0.0',
            private: true,
            socket: { publish: { npm: { version } } },
          }),
        )
        writeFileSync(
          path.join(cwd, 'README.md'),
          ['coverage.svg', 'badge-follow-x.svg', 'badge-follow-bluesky.svg']
            .map(name => `![Badge](assets/${name})`)
            .join('\n'),
        )
        mkdirSync(path.join(cwd, 'scripts'))
        writeFileSync(
          path.join(cwd, 'scripts/install.sh'),
          readFileSync(path.join(root, 'scripts/install.sh')),
        )
        const packageBefore = readFileSync(
          path.join(cwd, 'package.json'),
          'utf8',
        )
        const readmeBefore = readFileSync(path.join(cwd, 'README.md'), 'utf8')
        const result = spawnSync(
          'bash',
          [
            '-c',
            `node() {
              if [[ "$1" == '.github/scripts/smoke-test-tarball.mts' ]]; then
                cmp README.md "$RUNNER_TEMP/packed-readme.md"
                cp "$RUNNER_TEMP/packed-readme.md" "$RUNNER_TEMP/\${PKG##*/}.readme"
                printf '%s\n' "$PKG" >> "$RUNNER_TEMP/packages.txt"
              else
                command node "$SOURCE_ROOT/$1"
              fi
            }
            pnpm() {
              [[ "$1" == pack ]]
              if [[ "$FAIL_PACK" == true ]]; then
                printf '%s\n' 'test pack failed' >&2
                return 1
              fi
              jq -e --arg expected "$VERSION" '.version == $expected and (has("private") | not)' package.json >/dev/null
              cp README.md "$RUNNER_TEMP/packed-readme.md"
            }
            env() {
              [[ "$*" == *' pnpm run build:dist' ]]
            }
            ${stablePackScript}`,
          ],
          {
            cwd,
            env: {
              ...process.env,
              FAIL_PACK: String(failPack),
              RUNNER_TEMP: cwd,
              SOURCE_ROOT: root,
              VERSION: version,
            },
            encoding: 'utf8',
          },
        )
        expect(readFileSync(path.join(cwd, 'package.json'), 'utf8')).toBe(
          packageBefore,
        )
        expect(readFileSync(path.join(cwd, 'README.md'), 'utf8')).toBe(
          readmeBefore,
        )
        if (failPack) {
          expect(result.status).toBe(1)
          expect(result.stderr).toContain('test pack failed')
          return
        }
        expect(result.status, result.stderr).toBe(0)
        expect(
          readFileSync(path.join(cwd, 'packages.txt'), 'utf8')
            .trim()
            .split(/\r?\n/u),
        ).toEqual([
          'socket',
          '@socketsecurity/cli',
          '@socketsecurity/cli-with-sentry',
        ])
        const base = `https://raw.githubusercontent.com/SocketDev/socket-cli/v${version}/assets/`
        const expectedReadme = [
          'coverage.svg',
          'badge-follow-x.svg',
          'badge-follow-bluesky.svg',
        ]
          .map(name => `![Badge](${base}${name})`)
          .join('\n')
        for (const name of ['socket', 'cli', 'cli-with-sentry']) {
          expect(readFileSync(path.join(cwd, `${name}.readme`), 'utf8')).toBe(
            expectedReadme,
          )
        }
      } finally {
        rmSync(cwd, { force: true, recursive: true })
      }
    },
  )

  it('runs the same stable pack steps in PR CI and rehearses the RC launcher', () => {
    const ci = parse(
      readFileSync(
        new URL('../../../../.github/workflows/ci.yml', import.meta.url),
        'utf8',
      ),
    ) as { jobs: { test: ReleaseJob } }
    const rehearsal = ci.jobs.test.steps.find(
      step =>
        step.name === 'Rehearse stable npm packs and the native RC launcher',
    )
    expect(rehearsal?.if).toBe(
      "matrix.suite == 'fast' && matrix.lane == 'linux-26'",
    )
    expect(rehearsal?.run).toContain(stablePackCommand)
    expect(rehearsal?.run).toContain(
      'pnpm pack:native root --out "$RUNNER_TEMP/launcher"',
    )
  })

  it('builds and tests each native package before the install check', () => {
    const steps = workflow.jobs['native-packages'].steps
    const commands = [
      'pnpm run build:dist:src',
      'pnpm test:sea',
      'pnpm pack:native platform --out "$RUNNER_TEMP/platform"',
      'PKG=socket node .github/scripts/smoke-test-tarball.mts',
    ]
    for (const operator of ['==', '!=']) {
      const lines = steps
        .filter(
          step => step.if === `matrix.target ${operator} 'linux-x64-musl'`,
        )
        .flatMap(step => step.run?.split('\n').map(line => line.trim()) ?? [])
      expect(lines.filter(line => commands.includes(line))).toEqual(commands)
    }
  })

  it('builds native packages without fetching a Coana archive', () => {
    const nativePackages = workflow.jobs['native-packages']
    const steps = [nativePackages, ...nativePackages.steps]
    for (const step of steps) {
      const keys = Object.keys(step.env ?? {})
      expect(keys).not.toContain('COANA_RELEASE_READ_TOKEN')
      expect(keys).not.toContain('SOCKET_SEA_COANA_ARCHIVE')
    }
    const commands = nativePackages.steps.map(step => step.run ?? '').join('\n')
    expect(commands).not.toContain('coana-tech/coana-package-manager')
    expect(commands).not.toContain('SOCKET_SEA_COANA_ARCHIVE')
  })

  it('only shares Apple credentials with the native signing steps', () => {
    const steps = workflow.jobs['native-packages'].steps.filter(step =>
      Object.keys(step.env ?? {}).some(key => key.startsWith('APPLE_')),
    )
    expect(steps.map(step => step.run)).toEqual([
      'pnpm test:sea',
      'pnpm pack:native platform --out "$RUNNER_TEMP/platform"',
    ])
    for (const step of steps) {
      expect(step.env?.['SOCKET_CLI_NATIVE_TEST_REQUIRE_APPLE_SIGNATURE']).toBe(
        "${{ !inputs.dry-run && runner.os == 'macOS' && '1' || '0' }}",
      )
      for (const [name, value] of Object.entries(step.env ?? {})) {
        if (name.startsWith('APPLE_')) {
          expect(value).toContain("!inputs.dry-run && runner.os == 'macOS'")
        }
      }
    }
  })

  it('limits the release bump patch to version metadata and the installer pin', () => {
    expect(workflow.env['RELEASE_PATCH_PATHS']?.trim().split(/\s+/u)).toEqual([
      'CHANGELOG.md',
      'package.json',
      'scripts/install.sh',
    ])
  })

  it('selects the commit that changed the npm version before the manifest migration', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'npm-release-history-'))
    try {
      git(directory, ['init', '--quiet', '--template='])
      function commit(manifest: object) {
        writeFileSync(
          path.join(directory, 'package.json'),
          JSON.stringify(manifest),
        )
        git(directory, ['add', 'package.json'])
        git(directory, [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          '-c',
          'commit.gpgSign=false',
          'commit',
          '-m',
          'fixture',
        ])
        return git(directory, ['rev-parse', 'HEAD']).trim()
      }
      commit({ version: '1.22.0' })
      const released = commit({ version: '1.23.0' })
      commit({
        version: '0.0.0',
        private: true,
        socket: { publish: { npm: { version: '1.23.0' } } },
      })
      const output = path.join(directory, 'output')
      const step = workflow.jobs.verify.steps.find(
        step => step.id === 'release-source',
      )!
      const result = spawnSync('bash', ['-c', step.run!], {
        cwd: directory,
        encoding: 'utf8',
        env: {
          ...process.env,
          RELEASE_LANE: 'v1.x',
          REQUESTED_VERSION: '',
          GITHUB_OUTPUT: output,
        },
      })
      expect(result.status, result.stderr).toBe(0)
      expect(readFileSync(output, 'utf8')).toContain('version=1.23.0')
      expect(git(directory, ['rev-parse', 'HEAD']).trim()).toBe(released)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('binds a fresh build to the dispatch after checking reservations', () => {
    const steps = workflow.jobs.verify.steps
    expect(steps.findIndex(step => step.id === 'release-source')).toBe(
      steps.findIndex(step => step.name === 'Checkout source') + 1,
    )
    const bind = steps.findIndex(
      step => step.name === 'Bind a fresh build to the dispatch commit',
    )
    expect(bind).toBeGreaterThan(
      steps.findIndex(step => step.id === 'reservation'),
    )
    expect(steps[bind]?.if).toBe(
      "inputs.mode == 'publish' && inputs.dry-run == false && steps.reservation.outputs.run == ''",
    )
    expect(bind).toBeLessThan(
      steps.findIndex(
        step => step.name === 'Verify the release commit before staging',
      ),
    )
  })

  it.each([
    ['1.23.0', '2.9.0-rc.7', true],
    ['1.24.0', '2.9.0-rc.7', false],
    ['1.23.0', '2.9.0-rc.8', false],
  ])(
    'checks dispatch manifest versions %s and %s before choosing a build',
    (stable, native, matches) => {
      const directory = mkdtempSync(path.join(tmpdir(), 'npm-release-bind-'))
      try {
        git(directory, ['init', '--quiet', '--template='])
        function commit(stable: string, native: string) {
          writeFileSync(
            path.join(directory, 'package.json'),
            JSON.stringify({
              socket: {
                publish: { npm: { version: stable }, sea: { version: native } },
              },
            }),
          )
          git(directory, ['add', 'package.json'])
          git(directory, [
            '-c',
            'user.name=Fixture',
            '-c',
            'user.email=fixture@example.test',
            '-c',
            'commit.gpgSign=false',
            'commit',
            '--allow-empty',
            '-m',
            'fixture',
          ])
          return git(directory, ['rev-parse', 'HEAD'])
        }
        const prepared = commit('1.23.0', '2.9.0-rc.7')
        const dispatch = commit(stable, native)
        git(directory, ['checkout', '--quiet', '--detach', prepared])
        const step = workflow.jobs.verify.steps.find(
          step => step.name === 'Bind a fresh build to the dispatch commit',
        )!
        const result = spawnSync('bash', ['-c', step.run!], {
          cwd: directory,
          encoding: 'utf8',
          env: {
            ...process.env,
            VERSION: '1.23.0',
            NATIVE_VERSION: '2.9.0-rc.7',
            GITHUB_SHA: dispatch,
          },
        })
        expect(result.status, result.stderr).toBe(matches ? 0 : 1)
        expect(git(directory, ['rev-parse', 'HEAD'])).toBe(
          matches ? dispatch : prepared,
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  it.each([
    ['v2-rc', 'v1.x', '2.9.0-rc.7', '2.9.0-rc.7', true],
    ['v2-rc', 'v1.x', '2.9.0-rc.7', '', true],
    ['v2-rc', 'v1.x', '2.9.0-rc.7', '2.9.0-rc.8', false],
    ['v2-rc', 'v1.x', '2.9.0', '', false],
    ['v2-rc', 'v1.x', undefined, '', false],
    ['v1.x', 'v1.x', '2.9.0-rc.7', '2.9.0-rc.7', false],
    ['v2-rc', 'feature', '2.9.0-rc.7', '', false],
  ] as const)(
    'selects the prepared RC for %s on %s at %s with request "%s": %s',
    (lane, branch, version, requested, allowed) => {
      const directory = mkdtempSync(path.join(tmpdir(), 'prepared-native-rc-'))
      try {
        writeFileSync(
          path.join(directory, 'package.json'),
          JSON.stringify({
            version: '1.0.0',
            socket: { publish: { sea: { version: version } } },
          }),
        )
        const output = path.join(directory, 'output')
        const step = workflow.jobs.verify.steps.find(
          candidate => candidate.id === 'release-source',
        )!
        const result = spawnSync('bash', ['-c', step.run!], {
          cwd: directory,
          encoding: 'utf8',
          env: {
            ...process.env,
            RELEASE_LANE: lane,
            GITHUB_REF: 'refs/heads/' + branch,
            REQUESTED_VERSION: requested,
            DRY_RUN: 'false',
            GITHUB_OUTPUT: output,
          },
        })
        expect(result.status).toBe(allowed ? 0 : 1)
        if (allowed) {
          expect(readFileSync(output, 'utf8').trim()).toBe(
            'native-version=' + version,
          )
        }
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  it('verifies the selected release commit before npm staging', () => {
    const steps = workflow.jobs.verify.steps
    const checkoutIndex = steps.findIndex(
      step => step.name === 'Check out the release commit',
    )
    const verifyIndex = steps.findIndex(
      step => step.name === 'Verify the release commit before staging',
    )
    const verify = steps[verifyIndex]
    expect(verify?.if).toBe('${{ inputs.dry-run == false }}')
    expect(verify?.run).toContain('verify-release.mts" commit')
    const reservation = steps.findIndex(step => step.id === 'reservation')
    expect(reservation).toBeGreaterThan(checkoutIndex)
    expect(verifyIndex).toBeGreaterThan(reservation)
  })

  it('prints npm stage IDs and reserves a release tag only once', () => {
    const stage = workflow.jobs.publish.steps.find(
      step => step.name === 'Stage release packages',
    )
    expect(stage?.run).toContain('--json')
    expect(stage?.run).toContain('verify-release.mts" stage-output')
    expect(stage?.run).toContain('pnpm run approve:npm <stage-id>')
    const tag = workflow.jobs.publish.steps.find(
      step => step.name === 'Reserve release tags once',
    )
    expect(tag?.run).toContain('already reserved')
    expect(tag?.run).toContain('Recover its stage ID')
    const steps = workflow.jobs.publish.steps
    const upload = steps.find(step =>
      step.name?.includes('draft GitHub release'),
    )
    expect(upload?.if).toBe("steps.native-downloads.outputs.enabled == 'true'")
    expect(upload?.run).toContain('--verify-tag --draft --prerelease')
    expect(steps.indexOf(upload!)).toBeGreaterThan(steps.indexOf(tag!))
    expect(steps.indexOf(upload!)).toBeLessThan(steps.indexOf(stage!))
    const extract = steps.findIndex(step =>
      step.run?.includes('native-assets.mts" prepare'),
    )
    expect(extract).toBeGreaterThan(-1)
    expect(extract).toBeLessThan(
      steps.findIndex(
        step =>
          step.name ===
          'Verify packages and native files against the signed build',
      ),
    )
  })

  it('validates tag support and explicit dist-tags during rehearsal', () => {
    const steps = workflow.jobs.rehearse.steps
    expect(steps.map(step => step.name)).toEqual([
      'Install verified release toolchain',
      'Load staging rehearsal scripts',
      'Require pnpm stage publish support for --tag',
      'Download verified tarballs',
      'Require explicit npm dist-tags',
    ])
    const result = spawnSync(
      process.execPath,
      ['.github/scripts/verify-release.mts', 'dist-tags'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          RELEASE_LANE: 'paired',
          VERSION: '1.6.0',
          NATIVE_VERSION: '',
          NPM_DIST_TAG: 'latest',
          NATIVE_DIST_TAG: '',
        },
      },
    )
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(
      'Release versions do not match release-lane: paired',
    )
  })

  it.skipIf(process.platform === 'win32')(
    'reserves both tags atomically',
    () => {
      const directory = mkdtempSync(path.join(tmpdir(), 'npm-tag-reservation-'))
      const remote = path.join(directory, 'fixture.git')
      const source = path.join(directory, 'source')
      try {
        mkdirSync(source)
        git(directory, ['init', '--bare', remote])
        git(source, ['init'])
        git(source, [
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          '-c',
          'commit.gpgSign=false',
          'commit',
          '--allow-empty',
          '-m',
          'fixture',
        ])
        git(source, ['push', remote, 'HEAD:refs/heads/main'])
        const sha = git(source, ['rev-parse', 'HEAD'])
        const hook = path.join(remote, 'hooks', 'update')
        writeFileSync(hook, '#!/bin/sh\n[ "$1" != refs/tags/v2.1.0-rc.0 ]\n', {
          mode: 0o755,
        })
        const step = workflow.jobs.publish.steps.find(
          step => step.name === 'Reserve release tags once',
        )
        const run = () =>
          spawnSync(
            'bash',
            ['-c', 'gh() { echo "HTTP 404" >&2; return 1; }\n' + step!.run],
            {
              encoding: 'utf8',
              env: {
                ...process.env,
                GITHUB_SERVER_URL: directory,
                GH_TOKEN: 'fixture',
                NATIVE_VERSION: '2.1.0-rc.0',
                PUBLISHED_SHA: sha,
                REPO: 'fixture.git',
                RUNNER_TEMP: directory,
                VERSION: '1.6.0',
              },
            },
          )
        expect(run().status).not.toBe(0)
        expect(git(remote, ['tag', '--list'])).toBe('')
        rmSync(hook)
        const result = run()
        expect(result.status, result.stderr).toBe(0)
        expect(git(remote, ['tag', '--list']).split('\n')).toEqual([
          'v1.6.0',
          'v2.1.0-rc.0',
        ])
      } finally {
        rmSync(directory, { force: true, recursive: true })
      }
    },
  )

  it('parses npm stage JSON after pnpm progress output', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'npm-stage-output-'))
    const outputPath = path.join(directory, 'output.json')
    const summaryPath = path.join(directory, 'summary.md')
    const tarballPath = path.join(directory, 'socket-2.1.0-rc.0.tgz')
    const stageId = '12345678-1234-4123-8123-123456789abc'
    try {
      writeFileSync(
        outputPath,
        [
          'GET https://example.invalid/idtoken 200 193ms',
          '[WARN] Registry request was retried',
          'Staging socket@2.1.0-rc.0',
          JSON.stringify({
            socket: {
              name: 'socket',
              version: '2.1.0-rc.0',
              stageId,
            },
          }),
          '',
        ].join('\n'),
      )
      execFileSync(process.execPath, [
        '.github/scripts/verify-release.mts',
        'stage-output',
        outputPath,
        summaryPath,
        tarballPath,
      ])
      expect(readFileSync(summaryPath, 'utf8')).toContain(stageId)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('selects the expected stage package count from the cross-job version output', () => {
    const stage = workflow.jobs.publish.steps.find(
      step => step.name === 'Stage release packages',
    )
    expect(workflow.jobs.publish.env).toMatchObject({
      VERSION: '${{ needs.verify.outputs.version }}',
      NATIVE_VERSION: '${{ needs.verify.outputs.native-version }}',
    })
    expect(stage?.run).toContain('verify-release.mts" tarball-count')
    expect(stage?.run).not.toContain('NPM_PRERELEASE_RELEASE')
  })

  it.each([
    { route: 'paired', includeStable: true, includeNative: true },
    { route: 'v1.x', includeStable: true, includeNative: false },
    { route: 'v2-rc', includeStable: false, includeNative: true },
    {
      route: 'v2-rc with no dist-tag',
      includeStable: false,
      includeNative: true,
      nativeTag: '',
      error: 'requires the explicit npm dist-tag rc-2.1.0',
    },
    {
      route: 'paired with latest on its RC',
      includeStable: true,
      includeNative: true,
      nativeTag: 'latest',
      error: 'requires the explicit npm dist-tag rc-2.1.0',
    },
    {
      route: 'v2-rc with a different dist-tag',
      includeStable: false,
      includeNative: true,
      nativeTag: 'rc-2.2.0',
      error: 'requires the explicit npm dist-tag rc-2.1.0',
    },
    {
      route: 'v1.x with no dist-tag',
      includeStable: true,
      includeNative: false,
      stableTag: '',
      error: 'requires the explicit npm dist-tag latest',
    },
    {
      route: 'RC version misrouted as stable',
      includeStable: true,
      includeNative: false,
      stableVersion: '2.1.0-rc.0',
      error: 'Invalid stable v1.x release version',
    },
  ])(
    'stages only packages with valid explicit dist-tags for $route',
    ({
      error,
      includeNative,
      includeStable,
      nativeTag,
      stableTag,
      stableVersion,
    }) => {
      const stage = workflow.jobs.publish.steps.find(
        step => step.name === 'Stage release packages',
      )!
      const directory = mkdtempSync(path.join(tmpdir(), 'paired-npm-stage-'))
      const stable = '1.19.0'
      const native = '2.1.0-rc.0'
      const targets = [
        'darwin-arm64',
        'linux-arm64',
        'linux-x64',
        'linux-x64-musl',
        'win32-arm64',
        'win32-x64',
      ]
      const nativePackages = [
        ...targets.map(target => `@socketsecurity/socket-cli-${target}`),
        'socket',
      ]
      const stablePackages = [
        'socket',
        '@socketsecurity/cli',
        '@socketsecurity/cli-with-sentry',
      ]
      const log = path.join(directory, 'staged.log')
      const summary = path.join(directory, 'summary.md')
      try {
        for (const [track, version, packages] of [
          ['native', native, nativePackages],
          ['stable', stable, stablePackages],
        ] as const) {
          const dist = path.join(directory, 'dist', track)
          mkdirSync(dist, { recursive: true })
          for (const name of packages) {
            writeFileSync(
              path.join(dist, releaseTarballName(name, version)),
              '',
            )
          }
        }
        const firstPackage = nativePackages[0]!
        for (const file of [
          '.github/scripts/verify-release.mts',
          'scripts/release/packages.mts',
        ]) {
          const target = path.join(directory, file)
          mkdirSync(path.dirname(target), { recursive: true })
          writeFileSync(
            target,
            readFileSync(new URL(`../../../../${file}`, import.meta.url)),
          )
        }
        writeFileSync(
          path.join(directory, 'pnpm'),
          '#!/bin/sh\nexec node "$(dirname "$0")/fake-stage.cjs" "$@"\n',
          { mode: 0o700 },
        )
        writeFileSync(
          path.join(directory, 'fake-stage.cjs'),
          `
const { appendFileSync } = require('node:fs')
const { basename } = require('node:path')
const [, , command, action, tarball, ...flags] = process.argv
if (command !== 'stage' || action !== 'publish') process.exit(1)
const filename = basename(tarball)
const [, slug, version] = /^(.+?)-(\\d+\\.\\d+\\.\\d+(?:-rc\\.\\d+)?)\\.tgz$/.exec(filename)
const name = slug.replace(/^socketsecurity-/, '@socketsecurity/')
const tag = flags[flags.indexOf('--tag') + 1]
const usesFirstStageToken = process.env.NODE_AUTH_TOKEN === 'fixture-token'
if (usesFirstStageToken !== (name === process.env.FIRST_PLATFORM_PACKAGE)) process.exit(2)
appendFileSync(process.env.STAGE_LOG, name + '@' + version + ' ' + tag + '\\n')
console.log(JSON.stringify({ stage: { name, version, stageId: '12345678-1234-4123-8123-123456789abc' } }))
`,
        )
        if (includeNative) {
          // Node can preload the stub on Windows, where it finds curl.exe
          // instead of an extensionless shell script on PATH.
          const registryStub = new URL(
            './fixtures/first-release-registry.mjs',
            import.meta.url,
          )
          const preflight = workflow.jobs.publish.steps.find(
            step => step.name === 'Check first-release authentication',
          )!
          const check = spawnSync('bash', ['-c', preflight.run!], {
            encoding: 'utf8',
            env: {
              ...process.env,
              NODE_OPTIONS: `--import ${registryStub.href}`,
              // The check writes the missing package list for staging to read.
              RUNNER_TEMP: directory,
              BOOTSTRAP_AVAILABLE: 'true',
              NATIVE_VERSION: native,
            },
          })
          expect(check.status, check.stderr).toBe(0)
        }
        const result = spawnSync('bash', ['-c', stage.run!], {
          encoding: 'utf8',
          timeout: 25_000,
          env: {
            ...process.env,
            PATH: directory + path.delimiter + process.env['PATH'],
            STAGE_LOG: log,
            RUNNER_TEMP: directory,
            GITHUB_STEP_SUMMARY: summary,
            FIRST_STAGE_TOKEN: 'fixture-token',
            FIRST_PLATFORM_PACKAGE: firstPackage,
            NODE_AUTH_TOKEN: '',
            VERSION: includeStable ? (stableVersion ?? stable) : '',
            NATIVE_VERSION: includeNative ? native : '',
            NPM_DIST_TAG: stableTag ?? 'latest',
            NATIVE_DIST_TAG: nativeTag ?? 'rc-2.1.0',
          },
        })
        expect(result.error).toBeUndefined()
        if (error) {
          expect(result.status).not.toBe(0)
          expect(result.stderr).toContain(error)
          expect(existsSync(log)).toBe(false)
          return
        }
        expect(result.status, result.stderr).toBe(0)
        const expected = [
          ...(includeNative
            ? nativePackages.map(name => `${name}@${native} rc-2.1.0`)
            : []),
          ...(includeStable
            ? stablePackages.map(name => `${name}@${stable} latest`)
            : []),
        ]
        expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(expected)
        expect(readFileSync(summary, 'utf8').trim().split('\n')).toHaveLength(
          expected.length,
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
    30_000,
  )

  it('fails before release reservation if the staging tool lacks --tag support', () => {
    const steps = workflow.jobs.publish.steps
    const support = steps.findIndex(
      step => step.name === 'Require pnpm stage publish support for --tag',
    )
    const tags = steps.findIndex(
      step => step.name === 'Require explicit npm dist-tags',
    )
    const reserve = steps.findIndex(
      step => step.name === 'Reserve release tags once',
    )
    expect(support).toBeGreaterThanOrEqual(0)
    expect(tags).toBeGreaterThan(support)
    expect(reserve).toBeGreaterThan(tags)

    const script =
      'pnpm() { printf "%s\\n" "$STAGE_HELP"; }\n' + steps[support]!.run
    const run = (help: string) =>
      spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: { ...process.env, STAGE_HELP: help },
      })
    expect(run('  --tag <TAG>').status).toBe(0)
    const result = run('  --access <ACCESS>')
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain(
      'pnpm stage publish must support an explicit --tag',
    )
  })

  it('checks signed default-branch tags and npm availability before finalization', () => {
    const steps = githubReleaseWorkflow.jobs.release.steps
    const checkout = steps.find(
      step => step.name === 'Check out default branch and reserved tag',
    )
    const check = steps.find(
      step =>
        step.name === 'Validate release policy and wait for npm publication',
    )
    const finalize = steps.find(
      step => step.name === 'Create or retry GitHub release finalization',
    )
    expect(checkout?.run).toContain('commit.verification.verified')
    expect(checkout?.run).toContain('git merge-base --is-ancestor')
    expect(check?.run).toContain('availability.mts')
    const checkIndex = steps.findIndex(step => step === check)
    const finalizeIndex = steps.findIndex(step => step === finalize)
    expect(checkIndex).toBeGreaterThanOrEqual(0)
    expect(finalizeIndex).toBeGreaterThan(checkIndex)
    expect(finalize?.run).toContain('make_latest=false')
    expect(finalize?.run).toContain(
      'gh release view "$TAG" --repo "$REPOSITORY" --json databaseId',
    )
    expect(finalize?.run).not.toContain('releases/tags/${TAG}')
    expect(finalize?.run).toContain('native-assets.mts" verify')
    expect(finalize?.run).toContain(
      'git ls-tree --name-only HEAD -- scripts/release/native-assets.mts',
    )
    expect(finalize?.run).toContain(
      'RELEASE_FLAGS=(--notes-file "$RUNNER_TEMP/release-notes.md")',
    )
  })

  it('publishes the native CLI for the configured prerelease policy', () => {
    const verifySteps = workflow.jobs.verify.steps
    const versionGuard = verifySteps.find(
      step => step.name === 'Resolve release metadata',
    )
    const versionGuardIndex = verifySteps.findIndex(
      step => step.name === 'Resolve release metadata',
    )
    const buildIndex = verifySteps.findIndex(
      step => step.name === 'Pack native launcher',
    )
    expect(versionGuard).toBeDefined()
    expect(versionGuard?.if).toBeUndefined()
    expect(versionGuard?.run).toContain('validate-npm-policy.mts')
    expect(versionGuardIndex).toBeGreaterThanOrEqual(0)
    expect(versionGuardIndex).toBeLessThan(buildIndex)

    const prepareStep = workflow.jobs.prepare.steps.find(
      step => step.id === 'bump',
    )
    expect(prepareStep?.env?.SOCKET_CLI_RELEASE_LANE).toBe(
      '${{ env.RELEASE_LANE }}',
    )
    const stable = verifySteps.find(
      step => step.name === 'Build, pack, and smoke test stable packages',
    )
    expect(stable?.if).toBe(
      "steps.release-meta.outputs.version != '' && steps.reservation.outputs.run == ''",
    )
    expect(stable?.run).toBe(stablePackCommand)
    expect(stablePackScript.match(/^pack .+$/gmu)).toEqual([
      'pack socket',
      'pack @socketsecurity/cli INLINED_SOCKET_CLI_LEGACY_BUILD=1',
      'pack @socketsecurity/cli-with-sentry INLINED_SOCKET_CLI_SENTRY_BUILD=1',
    ])

    const manifest = JSON.parse(
      readFileSync(
        new URL('../../../../package.json', import.meta.url),
        'utf8',
      ),
    )
    expect(manifest).toMatchObject({ private: true, version: '0.0.0' })
    const { npm, sea } = manifest.socket.publish
    expect(semver.satisfies(npm.version, '1.x')).toBe(true)
    expect(npmDistTagForRelease(npm.version, SEA_RELEASE_POLICY)).toBe('latest')
    expect(matchesReleasePolicy(sea.version, SEA_RELEASE_POLICY)).toBe(true)
    expect(npmDistTagForRelease(sea.version, SEA_RELEASE_POLICY)).toBe(
      SEA_RELEASE_POLICY.distTag,
    )
    expect(manifest.publishConfig?.tag).toBeUndefined()
    expect(workflow.on.workflow_dispatch.inputs['release-lane']).toMatchObject({
      default: 'paired',
      options: ['paired', 'v1.x', 'v2-rc'],
    })
  })

  it('uses the migrated trusted publisher environment', () => {
    expect(workflow.jobs.publish.environment).toBe('publish-npm')
    expect(workflow.jobs.publish.permissions['id-token']).toBe('write')
  })

  it('serializes the release branch across dist-tags', () => {
    expect(workflow.concurrency).toEqual({
      group: 'npm-publish-${{ github.repository }}-${{ github.ref }}',
      'cancel-in-progress': false,
    })
  })

  it('keeps registry credentials out of verification and defaults to dry run', () => {
    expect(workflow.jobs.verify.environment).toBeUndefined()
    expect(workflow.jobs.verify.permissions['id-token']).toBeUndefined()
    expect(workflow.on.workflow_dispatch.inputs['dry-run']?.default).toBe(true)
    expect(workflow.jobs.publish.if).toBe(
      "${{ !cancelled() && needs.verify.result == 'success' && (needs.verify.outputs.native-version == '' || needs.notarize.result == 'success') && (needs.native-packages.result == 'success' || ((needs.verify.outputs.native-version == '' || needs.verify.outputs.artifact-run != '') && needs.native-packages.result == 'skipped')) && (needs.attest.result == 'success' || (needs.verify.outputs.artifact-run != '' && needs.attest.result == 'skipped')) && inputs.mode == 'publish' && inputs.dry-run == false }}",
    )
  })

  it('tags the commit verify built', () => {
    expect(workflow.jobs.verify.outputs.sha).toBe(
      '${{ steps.release-meta.outputs.sha }}',
    )
  })

  it('checks the dispatch commit and receipts before signing packages', () => {
    const { attest } = workflow.jobs
    const check = attest.steps.findIndex(
      step => step.name === 'Match the build to the dispatch',
    )
    expect(attest.if).toContain('inputs.dry-run == false')
    expect(attest.if).toContain("needs.verify.outputs.artifact-run == ''")
    expect(check).toBeGreaterThan(-1)
    const signing = attest.steps.findIndex(
      step => step.uses === './.github/actions/attest-release',
    )
    const receipts = attest.steps.findIndex(
      step => step.name === 'Download verified tarballs',
    )
    expect(receipts).toBeGreaterThan(check)
    const extract = attest.steps.findIndex(step =>
      step.run?.includes('native-assets.mts" prepare'),
    )
    expect(extract).toBeGreaterThan(receipts)
    expect(signing).toBeGreaterThan(extract)
    const run = (sha: string) =>
      spawnSync('bash', ['-c', attest.steps[check]!.run!], {
        env: { BUILD_SHA: 'abc', GITHUB_SHA: sha },
        encoding: 'utf8',
      })
    expect(run('abc').status).toBe(0)
    expect(run('def').stdout).toContain('Prepare a new release')
    expect(run('def').status).toBe(1)
    expect(attest.environment).toBeUndefined()
    expect(attest.permissions).toEqual({
      actions: 'read',
      attestations: 'write',
      contents: 'read',
      'id-token': 'write',
    })
    expect(workflow.jobs.verify.permissions.attestations).toBeUndefined()
  })

  it.each([
    ['fresh', '', true, 'enabled=true'],
    ['current', '42', true, 'enabled=true'],
    ['legacy', '42', true, 'enabled=false'],
    ['truncated', '42', false, ''],
  ])(
    'selects native downloads for a %s build',
    (scenario, runId, ok, expected) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'native-download-policy-'))
      try {
        const step = workflow.jobs.publish.steps.find(
          item => item.id === 'native-downloads',
        )!
        const output = path.join(dir, 'output')
        writeFileSync(output, '')
        const fake = `gh() {
        test "$1" = api
        test "$2" = "repos/SocketDev/socket-cli/git/trees/${'a'.repeat(40)}?recursive=1"
        case "$MODE" in
          current) echo '{"truncated":false,"tree":[{"path":"scripts/release/native-assets.mts","type":"blob"}]}' ;;
          legacy) echo '{"truncated":false,"tree":[]}' ;;
          truncated) echo '{"truncated":true,"tree":[]}' ;;
          *) exit 1 ;;
        esac
      }`
        const result = spawnSync('bash', ['-c', fake + '\n' + step.run!], {
          encoding: 'utf8',
          env: {
            ...process.env,
            BUILD_SHA: 'a'.repeat(40),
            GITHUB_OUTPUT: output,
            GITHUB_REPOSITORY: 'SocketDev/socket-cli',
            MODE: scenario,
            ORIGINAL_RUN: runId,
          },
        })
        expect(result.status === 0, result.stderr).toBe(ok)
        expect(readFileSync(output, 'utf8').trim()).toBe(expected)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  it.each([
    ['legacy', 'none', true],
    ['legacy', 'unverified', false],
    ['legacy', 'already-public', true],
    ['current', 'none', false],
    ['current', 'verified', true],
    ['current', 'unverified', false],
    ['current', 'lookup-error', false],
  ])(
    'finalizes a %s native release with %s downloads only if safe',
    (source, downloads, ok) => {
      const directory = mkdtempSync(path.join(tmpdir(), 'native-finalize-'))
      try {
        const step = githubReleaseWorkflow.jobs.release.steps.find(
          item => item.name === 'Create or retry GitHub release finalization',
        )!
        const fake = `gh() {
        case "$1 $2" in
          'release view')
            if [[ "$DOWNLOADS" == lookup-error ]]; then echo "timeout" >&2; return 1; fi
            if [[ "$DOWNLOADS" != none || -e "$RUNNER_TEMP/draft" ]]; then
              echo 123
            else
              echo "release not found" >&2
              return 1
            fi ;;
          'release create')
            [[ "$SOURCE" == legacy && "$*" == *'--draft --prerelease --notes '* ]]
            : > "$RUNNER_TEMP/draft" ;;
          'api repos/SocketDev/socket-cli/releases/123')
            if [[ "$*" == *'-X PATCH'* ]]; then
              : > "$RUNNER_TEMP/published"
            elif [[ "$DOWNLOADS" == none ]]; then
              echo '{"tag_name":"v2.9.0-rc.7","prerelease":true,"draft":true,"author":{"login":"github-actions[bot]"},"assets":[]}'
            elif [[ "$DOWNLOADS" == already-public ]]; then
              echo '{"tag_name":"v2.9.0-rc.7","prerelease":true,"draft":false,"assets":[{}]}'
            else
              echo '{"tag_name":"v2.9.0-rc.7","prerelease":true,"draft":true,"author":{"login":"github-actions[bot]"},"assets":[{}]}'
            fi ;;
          *) exit 1 ;;
        esac
      }
      git() {
        case "$1" in
          ls-tree)
            if [[ "$SOURCE" == current ]]; then echo scripts/release/native-assets.mts; fi ;;
          rev-parse) echo '${'a'.repeat(40)}' ;;
          *) exit 1 ;;
        esac
      }
      node() {
        [[ "$1" == "$RUNNER_TEMP/scripts/release/native-assets.mts" && "$2" == verify && "$DOWNLOADS" == verified ]]
      }`
        const result = spawnSync('bash', ['-c', fake + '\n' + step.run!], {
          encoding: 'utf8',
          env: {
            ...process.env,
            DOWNLOADS: downloads,
            GITHUB_WORKSPACE: directory,
            REPOSITORY: 'SocketDev/socket-cli',
            RUNNER_TEMP: directory,
            SOURCE: source,
            TAG: 'v2.9.0-rc.7',
            VERSION: '2.9.0-rc.7',
          },
        })
        expect(result.status === 0, result.stderr).toBe(ok)
        expect(existsSync(path.join(directory, 'published'))).toBe(
          ok && downloads !== 'already-public',
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  it('loads the pinned signing action from the workflow revision', () => {
    const [checkout] = workflow.jobs.attest.steps
    expect(checkout?.env?.['CHECKOUT_REF']).toBe('${{ github.workflow_sha }}')
    expect(checkout?.run).toContain('git checkout')
    const entry = new URL(
      '../../../../.github/actions/attest-release/dist/index.js',
      import.meta.url,
    )
    const object = execFileSync('git', ['hash-object', fileURLToPath(entry)], {
      encoding: 'utf8',
    }).trim()
    expect(object).toBe('1d6ee606d24ef314b15e8025c5d333f65574479f')
  })

  it('verifies the signed tarballs before reserving tags without a checkout', () => {
    const { publish } = workflow.jobs
    expect(publish.needs).toContain('attest')
    expect(publish.permissions.attestations).toBe('read')
    expect(publish.steps.some(step => step.uses)).toBe(false)
    expect(publish.steps.map(step => step.name)).not.toContain(
      'Checkout source',
    )
    expect(publish.steps.map(step => step.name)).not.toContain(
      'Install dependencies',
    )
    expect(publish.steps.map(step => step.name)).not.toContain('Build')
    const verify = publish.steps.findIndex(
      step =>
        step.name ===
        'Verify packages and native files against the signed build',
    )
    const reserve = publish.steps.findIndex(
      step => step.name === 'Reserve release tags once',
    )
    expect(verify).toBeGreaterThan(-1)
    expect(reserve).toBeGreaterThan(verify)
    expect(publish.steps[verify]?.env?.['BUILD_RUN']).toBe(
      '${{ needs.verify.outputs.artifact-run || steps.retry.outputs.run || github.run_id }}',
    )
    expect(publish.steps[verify]?.run).toContain(
      'node "$RUNNER_TEMP/scripts/release/provenance.mts" retry "$GITHUB_REPOSITORY" "$BUILD_SHA" "$BUILD_RUN" "$RUNNER_TEMP"/dist/*/*',
    )
  })

  it('checks registry availability through the release preflight entry', () => {
    const preflight = workflow.jobs.verify.steps.find(
      step => step.name === 'Refuse an already-published version',
    )
    expect(preflight?.run).toContain(
      'for version in "$VERSION" "$NATIVE_VERSION"',
    )
    expect(preflight?.run).toContain(
      'pnpm run release:preflight --version "$version"',
    )
  })
})

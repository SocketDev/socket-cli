import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

import { nativeTargetsForVersion } from '../../scripts/release/packages.mts'

const { GITHUB_OUTPUT, GITHUB_REPOSITORY, NATIVE_VERSION, VERSION } =
  process.env
const nativeTargets = NATIVE_VERSION ? nativeTargetsForVersion(NATIVE_VERSION) : []
const versions = [VERSION, NATIVE_VERSION].filter(Boolean)
const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8' }).trim()
const gh = (...args: string[]) =>
  execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
const expectedSha = process.env.EXPECTED_SHA
const names = versions.map(version => 'refs/tags/v' + version)
const remote = 'https://github.com/' + GITHUB_REPOSITORY + '.git'
const refs = git('ls-remote', '--refs', remote, ...names)
  .split('\n')
  .filter(Boolean)
if (refs.length) {
  if (!names.length || refs.length !== names.length) {
    throw new Error('Release reservations do not match the selected lane.')
  }
  const sha = refs[0]!.split('\t')[0]!
  if (
    !/^[a-f0-9]{40}$/u.test(sha) ||
    !names.every(ref => refs.includes(sha + '\t' + ref))
  ) {
    throw new Error('Release tags point to different commits.')
  }
  if (expectedSha && sha !== expectedSha) {
    throw new Error('Reserved SHA differs from the verified build.')
  }
  if (!expectedSha) {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'origin/v1.x'])
  }
  const repo = String(GITHUB_REPOSITORY)
  const api = (url: string) =>
    JSON.parse(gh('api', 'repos/' + repo + '/' + url))
  // Only the protected workflow job that actually created the tag can supply receipts.
  // Earlier workflows recorded those exact upload IDs and hashes in the job log.
  let found = false
  for (let page = 1; !found; page += 1) {
    const runs = api(
      'actions/workflows/publish-npm.yml/runs?branch=v1.x&event=workflow_dispatch&per_page=100&page=' +
        page,
    ).workflow_runs
    if (!runs.length) {
      break
    }
    for (const run of runs) {
      if (
        !['failure', 'cancelled', 'in_progress'].includes(
          run.conclusion ?? run.status,
        )
      ) {
        continue
      }
      for (
        let attempt = run.run_attempt;
        !found && attempt >= 1;
        attempt -= 1
      ) {
        if (expectedSha && String(run.id) !== process.env.GITHUB_RUN_ID) {
          continue
        }
        const jobs = api(
          'actions/runs/' +
            run.id +
            '/attempts/' +
            attempt +
            '/jobs?per_page=100',
        ).jobs
        const job = jobs.find(
          (item: { name: string }) => item.name === 'Mark and stage',
        )
        if (
          !job?.steps.some(
            (s: { name: string; conclusion: string }) =>
              s.name === 'Reserve release tags once' &&
              s.conclusion === 'success',
          )
        ) {
          continue
        }
        // The human-readable gh run view output can omit step names. Read
        // the selected job's runner log and keep its environment blocks intact.
        const response = await fetch(
          `https://api.github.com/repos/${repo}/actions/jobs/${job.id}/logs`,
          { headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` } },
        )
        if (!response.ok) {
          throw new Error(
            `Cannot read staging job ${job.id}: HTTP ${response.status}`,
          )
        }
        const log = (await response.text())
          .replace(/\r\n/gu, '\n')
          .replace(/^\uFEFF?\d{4}-\d{2}-\d{2}T[\d:.]+Z /gmu, '')
        const environments = [
          ...log.matchAll(/^env:\n([\s\S]*?)^##\[endgroup\]/gmu),
        ].map(match => match[1]!)
        const environmentFor = (key: string) => {
          const matches = environments.filter(block =>
            block.includes('  ' + key + ': '),
          )
          if (matches.length !== 1) {
            throw new Error(
              `Expected one ${key} environment in staging job ${job.id}.`,
            )
          }
          return matches[0]!
        }
        const reservation = environmentFor('PUBLISHED_SHA')
        const field = (block: string, key: string) =>
          block.match(new RegExp('^  ' + key + ': ([^\\n]*)$', 'mu'))?.[1]
        if (
          field(reservation, 'PUBLISHED_SHA') !== sha ||
          field(reservation, 'VERSION') !== (VERSION ?? '') ||
          field(reservation, 'NATIVE_VERSION') !== (NATIVE_VERSION ?? '')
        ) {
          continue
        }
        const inputs = environmentFor('ROOT_RECEIPT')
        const receipt = (value: unknown) =>
          typeof value === 'string' && /^[1-9]\d*:[a-f0-9]{64}$/u.test(value)
        const root = field(inputs, 'ROOT_RECEIPT')
        const launcher = field(inputs, 'NATIVE_ROOT_RECEIPT')
        const platforms = NATIVE_VERSION
          ? JSON.parse(
              inputs.match(/^  NATIVE_RECEIPTS: (\{[\s\S]*?^\})/mu)?.[1] ??
                'null',
            )
          : {}
        if (
          (VERSION && !receipt(root)) ||
          (NATIVE_VERSION &&
            (!receipt(launcher) ||
              !platforms ||
              Object.keys(platforms).length !== nativeTargets.length ||
              !nativeTargets.every(target => receipt(platforms[target]))))
        ) {
          throw new Error('Original upload receipts are unavailable.')
        }
        if (expectedSha) {
          const expected = JSON.parse(process.env.EXPECTED_PLATFORMS ?? '{}')
          if (
            (VERSION && root !== process.env.EXPECTED_ROOT) ||
            (NATIVE_VERSION &&
              (launcher !== process.env.EXPECTED_LAUNCHER ||
                Object.entries(platforms).some(
                  ([key, value]) => expected[key] !== value,
                )))
          ) {
            throw new Error('A rerun must use the original verified uploads.')
          }
        } else {
          execFileSync('git', ['checkout', '--detach', sha])
        }
        appendFileSync(
          GITHUB_OUTPUT!,
          'run=' +
            run.id +
            '\nreceipt=' +
            (root ?? '') +
            '\nlauncher=' +
            (launcher ?? '') +
            '\nplatforms=' +
            JSON.stringify(platforms) +
            '\n',
        )
        console.log(
          'Reusing verified artifacts from release run ' +
            run.id +
            ' at ' +
            sha,
        )
        found = true
      }
      if (found) {
        break
      }
    }
    if (runs.length < 100) {
      break
    }
  }
  if (!found) {
    throw new Error(
      'Reserved release has no matching failed staging run with verified artifacts.',
    )
  }
}

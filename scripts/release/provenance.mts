import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { releasePackagesForVersion } from './packages.mts'

const workflow = '.github/workflows/publish-npm.yml'

interface Verification {
  verificationResult: {
    signature: { certificate: { runInvocationURI: string } }
  }
}

// Use the run ID in the signing certificate, not the workflow's own claim.
export function buildRuns(results: Verification[], repo: string): string[] {
  const prefix = `https://github.com/${repo}/actions/runs/`
  return results.flatMap(({ verificationResult }) => {
    const uri = verificationResult.signature.certificate.runInvocationURI
    const match = uri?.startsWith(prefix)
      ? /^([1-9]\d*)\/attempts\/[1-9]\d*$/u.exec(uri.slice(prefix.length))
      : null
    return match ? [match[1]!] : []
  })
}

export function verifyBuild(
  file: string,
  repo: string,
  sha: string,
  run?: string,
): string[] {
  let results: string
  try {
    results = execFileSync(
      'gh',
      [
        'attestation',
        'verify',
        file,
        '--repo',
        repo,
        '--signer-workflow',
        `${repo}/${workflow}`,
        '--source-ref',
        'refs/heads/v1.x',
        '--source-digest',
        sha,
        '--format',
        'json',
      ],
      { encoding: 'utf8' },
    )
  } catch (cause) {
    const recovery = run
      ? 'If this run never issued an attestation, keep the reserved tag and prepare the next version.'
      : 'Recover the original signed build record before finalizing this release.'
    throw new Error(
      `Could not verify the build proof for ${file}. ${recovery}`,
      {
        cause,
      },
    )
  }
  const runs = buildRuns(JSON.parse(results), repo)
  if (!runs.length || (run && !runs.includes(run))) {
    throw new Error(
      `Missing build proof for ${file} at ${sha} from run ${run ?? 'unknown'}.`,
    )
  }
  return runs
}

interface NpmProof {
  attestations: Array<{
    predicateType: string
    bundle: { dsseEnvelope: { payload: string } }
  }>
}

export function npmSource(proof: NpmProof, repo: string, spec: string) {
  const slsa = 'https://slsa.dev/provenance/v1'
  const records = proof.attestations.filter(
    record => record.predicateType === slsa,
  )
  if (records.length !== 1) {
    throw new Error(`Expected one npm build record for ${spec}.`)
  }
  const statement = JSON.parse(
    Buffer.from(records[0]!.bundle.dsseEnvelope.payload, 'base64').toString(
      'utf8',
    ),
  )
  const source = statement.predicate.buildDefinition
  const signer = source.externalParameters.workflow
  const commit = source.resolvedDependencies[0]?.digest.gitCommit
  const subject = statement.subject[0]
  if (
    statement.predicateType !== slsa ||
    signer.repository !== `https://github.com/${repo}` ||
    signer.path !== workflow ||
    signer.ref !== 'refs/heads/v1.x' ||
    statement.subject.length !== 1 ||
    subject.name !== `pkg:npm/${spec.replace(/^@/u, '%40')}` ||
    !/^[a-f0-9]{128}$/u.test(subject.digest.sha512) ||
    !/^[a-f0-9]{40}$/u.test(commit)
  ) {
    throw new Error(`Unexpected npm build record for ${spec}.`)
  }
  return { commit: String(commit), sha512: String(subject.digest.sha512) }
}

async function registry(path: string) {
  const response = await fetch(`https://registry.npmjs.org/${path}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(90_000),
  })
  if (!response.ok) {
    throw new Error(`npm returned HTTP ${response.status} for ${path}.`)
  }
  return response
}

async function checkPublished(
  name: string,
  version: string,
  repo: string,
  sha: string,
) {
  const spec = `${name}@${version}`
  const response = await registry(`-/npm/v1/attestations/${spec}`)
  const { commit, sha512 } = npmSource(
    (await response.json()) as NpmProof,
    repo,
    spec,
  )
  if (commit === sha) {
    return
  }
  // npm records the retry commit. Require independent proof for the exact
  // published bytes before allowing a different commit through.
  console.warn(
    `${spec} names ${commit}, expected ${sha}. Checking the original build.`,
  )
  const file = `${name.split('/').at(-1)}-${version}.tgz`
  const tarball = await registry(`${name}/-/${file}`)
  const data = new Uint8Array(await tarball.arrayBuffer())
  if (createHash('sha512').update(data).digest('hex') !== sha512) {
    throw new Error(`npm digest mismatch for ${spec}.`)
  }
  const dir = mkdtempSync(join(tmpdir(), 'release-proof-'))
  try {
    const path = join(dir, file)
    writeFileSync(path, data)
    verifyBuild(path, repo, sha)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [mode, repo, sha, value, ...files] = process.argv.slice(2)
  if (!repo || !sha || !value || !/^[a-f0-9]{40}$/u.test(sha)) {
    throw new Error('Expected a repository, build commit and run or version.')
  }
  if (mode === 'retry' && files.length && /^[1-9]\d*$/u.test(value)) {
    for (const file of files) {
      verifyBuild(file, repo, sha, value)
    }
  } else if (mode === 'published') {
    for (const name of releasePackagesForVersion(value)) {
      // eslint-disable-next-line no-await-in-loop -- Download at most one platform package at a time.
      await checkPublished(name, value, repo, sha)
    }
  } else {
    throw new Error('Expected a retry with files or a published version.')
  }
}

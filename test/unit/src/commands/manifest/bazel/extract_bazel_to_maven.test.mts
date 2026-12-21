import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Mock collaborators BEFORE importing the orchestrator. The orchestrator
// composes pure-function discovery + the metadata cquery + a workspace
// walker; mocking these lets us drive end-to-end behaviour without a
// real Bazel toolchain.
vi.mock('../../../../../../src/commands/manifest/bazel/bin-detect.mts', () => ({
  resolveBazelBinary: vi.fn(async () => '/usr/local/bin/bazel'),
}))
vi.mock(
  '../../../../../../src/commands/manifest/bazel/output-base-check.mts',
  () => ({
    validateOutputBase: vi.fn(),
  }),
)
vi.mock('../../../../../../src/commands/manifest/bazel/java-shim.mts', () => ({
  ensureJavaOnPath: vi.fn(),
}))
vi.mock(
  '../../../../../../src/commands/manifest/bazel/python-shim.mts',
  () => ({
    provisionPythonShim: vi.fn(async (env: NodeJS.ProcessEnv) => ({
      env,
      shimDir: undefined,
    })),
  }),
)
vi.mock(
  '../../../../../../src/commands/manifest/bazel/workspace-detect.mts',
  () => ({
    detectWorkspaceMode: vi.fn(),
    getBazelInvocationFlags: vi.fn(() => []),
  }),
)
vi.mock(
  '../../../../../../src/commands/manifest/bazel/workspace-walk.mts',
  () => ({
    findWorkspaceRoots: vi.fn(),
  }),
)
vi.mock(
  '../../../../../../src/commands/manifest/bazel/query-runner.mts',
  () => ({
    buildMavenProbeFor: vi.fn(() => defaultMavenProbe),
    runBazelModShowMavenExtension: vi.fn(),
  }),
)
vi.mock(
  '../../../../../../src/commands/manifest/bazel/repo-discovery.mts',
  async () => {
    // Preserve `CONVENTIONAL_MAVEN_REPO_NAMES` + `probeCandidate` while
    // overriding `parseShowExtensionOutput` with a spy.
    const actual = await vi.importActual<
      typeof import('../../../../../../src/commands/manifest/bazel/repo-discovery.mts')
    >('../../../../../../src/commands/manifest/bazel/repo-discovery.mts')
    return {
      ...actual,
      parseShowExtensionOutput: vi.fn(actual.parseShowExtensionOutput),
    }
  },
)
vi.mock('../../../../../../src/commands/manifest/bazel/cquery.mts', () => ({
  runMetadataCqueryForRepo: vi.fn(),
}))
// Quiet the spawn calls reapBazelServer makes during cleanup.
vi.mock('../../../../../../src/utils/spawn.mts', () => ({
  spawn: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
}))

import { runMetadataCqueryForRepo } from '../../../../../../src/commands/manifest/bazel/cquery.mts'
import {
  dedupArtifactsByCoord,
  extractBazelToMaven,
  normalizeToMavenInstallJson,
} from '../../../../../../src/commands/manifest/bazel/extract_bazel_to_maven.mts'
import { provisionPythonShim } from '../../../../../../src/commands/manifest/bazel/python-shim.mts'
import {
  buildMavenProbeFor,
  runBazelModShowMavenExtension,
} from '../../../../../../src/commands/manifest/bazel/query-runner.mts'
import { parseShowExtensionOutput } from '../../../../../../src/commands/manifest/bazel/repo-discovery.mts'
import { detectWorkspaceMode } from '../../../../../../src/commands/manifest/bazel/workspace-detect.mts'
import { findWorkspaceRoots } from '../../../../../../src/commands/manifest/bazel/workspace-walk.mts'
import { logger } from '../../../../../../src/utils/logger.mts'
import * as socketJsonPaths from '../../../../../../src/utils/socket-json-paths.mts'

import type {
  CqueryRepoResult,
  ExtractedArtifact,
} from '../../../../../../src/commands/manifest/bazel/cquery.mts'

async function defaultMavenProbe(_: string): Promise<{
  code: number
  stdout: string
  stderr: string
}> {
  return {
    code: 1,
    stdout: '',
    stderr: "ERROR: No repository visible as '@x' from main repository\n",
  }
}

function readManifest(out: string, ...rel: string[]): unknown {
  return JSON.parse(
    readFileSync(
      path.join(out, '.socket-auto-manifest', ...rel, 'maven_install.json'),
      'utf8',
    ),
  )
}

function readNamedManifest(
  out: string,
  fileName: string,
  ...rel: string[]
): unknown {
  return JSON.parse(
    readFileSync(
      path.join(out, '.socket-auto-manifest', ...rel, fileName),
      'utf8',
    ),
  )
}

const mkResult = (over: Partial<CqueryRepoResult>): CqueryRepoResult => ({
  artifacts: [],
  durationMs: 0,
  repoName: 'maven',
  status: 'ok',
  stderr: '',
  unresolvedLabels: [],
  workspaceRelPath: '',
  ...over,
})

const mkArt = (
  coord: string,
  ruleName: string,
  over: Partial<ExtractedArtifact> = {},
): ExtractedArtifact => ({
  deps: [],
  mavenCoordinates: coord,
  ruleKind: 'jvm_import',
  ruleName,
  sourceRepo: 'maven',
  ...over,
})

const SHOW_EXT_HUB_ONLY = `## @@rules_jvm_external+//:extensions.bzl%maven:

Fetched repositories:
  - maven (imported by <root>)
`

describe('extractBazelToMaven', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'sock-bazel-x2m-'))
    vi.mocked(detectWorkspaceMode).mockReturnValue({
      bzlmod: true,
      workspace: false,
    })
    vi.mocked(findWorkspaceRoots).mockReturnValue([tmp])
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: SHOW_EXT_HUB_ONLY,
      stderr: '',
    })
    vi.mocked(parseShowExtensionOutput).mockClear()
    vi.mocked(runBazelModShowMavenExtension).mockClear()
    vi.mocked(runMetadataCqueryForRepo).mockReset()
    vi.mocked(buildMavenProbeFor).mockReset()
    vi.mocked(buildMavenProbeFor).mockReturnValue(async () => ({
      code: 1,
      stdout: '',
      stderr: "ERROR: No repository visible as '@x' from main repository\n",
    }))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('checks the auto output directory before starting Bazel', async () => {
    const check = vi.spyOn(socketJsonPaths, 'checkSocketJsonPathInside')
    check.mockReturnValueOnce({ ok: false, message: 'Cannot verify output' })
    vi.mocked(provisionPythonShim).mockClear()
    try {
      const result = await extractBazelToMaven({
        cwd: tmp,
        out: 'generated',
        outLayout: 'flat',
        outSource: 'socket.json',
        verbose: false,
        bazelFlags: undefined,
        bazelOutputBase: undefined,
        bazelRc: undefined,
        bin: undefined,
      })
      expect(result.status).toBe('hardFailure')
      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({
          resolved: path.join(tmp, 'generated', '.socket-auto-manifest'),
          setting: 'defaults.manifest.bazel.out',
        }),
      )
      expect(provisionPythonShim).not.toHaveBeenCalled()
    } finally {
      check.mockRestore()
    }
  })

  it('cleans up the Python shim when the configured Bazel output root is unusable', async () => {
    const shimDir = mkdtempSync(path.join(tmp, 'shim-'))
    const blockedRoot = path.join(tmp, 'output-root')
    writeFileSync(blockedRoot, 'existing file')
    vi.mocked(provisionPythonShim).mockImplementationOnce(async env => ({
      env,
      shimDir,
    }))
    const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)
    try {
      const result = await extractBazelToMaven({
        cwd: tmp,
        out: tmp,
        outLayout: 'flat',
        verbose: true,
        bazelFlags: undefined,
        bazelOutputBase: undefined,
        bazelRc: undefined,
        bin: undefined,
        env: { SOCKET_BAZEL_OUTPUT_ROOT: blockedRoot },
      })
      expect(result).toMatchObject({
        status: 'hardFailure',
        complete: false,
        manifestPaths: [],
      })
      expect(fail).toHaveBeenCalledWith(
        expect.stringContaining('Unexpected error in bazel2maven'),
      )
      expect(existsSync(shimDir)).toBe(false)
      expect(readFileSync(blockedRoot, 'utf8')).toBe('existing file')
    } finally {
      fail.mockRestore()
    }
  })

  it('writes a flat manifest to an explicitly selected output directory', async () => {
    const cwd = path.join(tmp, 'workspace')
    mkdirSync(cwd)
    vi.mocked(findWorkspaceRoots).mockReturnValue([cwd])
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [
          mkArt('com.google.guava:guava:33.0.0-jre', 'com_google_guava_guava'),
          mkArt('androidx.annotation:annotation:1.8.2', 'androidx_annotation'),
        ],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd,
      out: tmp,
      outLayout: 'flat',
      outSource: 'cli',
      verbose: false,
    })
    expect(result.status).toBe('complete')
    expect(result.artifactCount).toBe(2)
    expect(result.manifestPaths).toHaveLength(1)
    const manifest = readManifest(tmp) as {
      artifacts: Record<string, { version: string }>
    }
    expect(Object.keys(manifest.artifacts).sort()).toEqual([
      'androidx.annotation:annotation',
      'com.google.guava:guava',
    ])
  })

  it('returns status:noEcosystem when no workspace roots are discovered', async () => {
    vi.mocked(findWorkspaceRoots).mockReturnValue([])
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('noEcosystem')
    expect(result.manifestPaths).toEqual([])
  })

  it('returns a hard failure when the configured Bazel output base is inside the scanned workspace', async () => {
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: path.join(tmp, 'bazel-out'),
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })

    expect(result).toMatchObject({
      status: 'hardFailure',
      complete: false,
      artifactCount: 0,
      manifestPaths: [],
    })
  })

  it('reports a workspace mode read failure as failed instead of claiming complete', async () => {
    vi.mocked(detectWorkspaceMode).mockImplementation(() => {
      throw new Error('workspace file is unreadable')
    })

    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })

    expect(result).toMatchObject({ status: 'hardFailure', complete: false })
    expect(result.workspaceOutcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          load: 'failed',
          reason: 'workspace file is unreadable',
        }),
      ]),
    )
  })

  it('returns status:hardFailure when discovered repos write zero manifests', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({ artifacts: [], status: 'empty', repoName: 'maven' }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('hardFailure')
    expect(result.manifestPaths).toEqual([])
  })

  it('writes one manifest per workspace at mirrored paths (no cross-workspace aggregation)', async () => {
    const nested = path.join(tmp, 'examples', 'dagger')
    mkdirSync(nested, { recursive: true })
    vi.mocked(findWorkspaceRoots).mockReturnValue([tmp, nested])
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [
          // A previously-conflicting g:a at a different version per workspace
          // now lands in separate files without error.
          mkArt('com.google.guava:guava:32.0.0-jre', 'com_google_guava_guava'),
        ],
        repoName: 'maven',
        workspaceRelPath: '',
      }),
    )
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [
          mkArt('com.google.guava:guava:33.0.0-jre', 'com_google_guava_guava', {
            sourceRepo: 'examples/dagger:maven',
          }),
          mkArt('com.google.dagger:dagger:2.50', 'com_google_dagger_dagger', {
            sourceRepo: 'examples/dagger:maven',
          }),
        ],
        repoName: 'maven',
        workspaceRelPath: 'examples/dagger',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('complete')
    expect(result.manifestPaths).toHaveLength(2)
    // Root workspace: one file at the manifest dir root.
    const rootManifest = readManifest(tmp) as {
      artifacts: Record<string, { version: string }>
    }
    expect(rootManifest.artifacts['com.google.guava:guava']?.version).toBe(
      '32.0.0-jre',
    )
    // Nested workspace: mirrored path.
    const nestedManifest = readManifest(tmp, 'examples', 'dagger') as {
      artifacts: Record<string, { version: string }>
    }
    expect(Object.keys(nestedManifest.artifacts).sort()).toEqual([
      'com.google.dagger:dagger',
      'com.google.guava:guava',
    ])
    expect(nestedManifest.artifacts['com.google.guava:guava']?.version).toBe(
      '33.0.0-jre',
    )
  })

  it('writes one manifest per hub in a single workspace', async () => {
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: `## @@rules_jvm_external+//:extensions.bzl%maven:

Fetched repositories:
  - maven (imported by <root>)
  - maven_dev (imported by <root>)
`,
      stderr: '',
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:b:1.0', 'b')],
        repoName: 'maven_dev',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('complete')
    expect(result.manifestPaths).toHaveLength(2)
    expect(
      Object.keys(
        (readManifest(tmp) as { artifacts: Record<string, unknown> }).artifacts,
      ),
    ).toEqual(['com.example:a'])
    expect(
      Object.keys(
        (
          readNamedManifest(tmp, 'maven_dev_maven_install.json') as {
            artifacts: Record<string, unknown>
          }
        ).artifacts,
      ),
    ).toEqual(['com.example:b'])
  })

  it('unions resolved edges across deduped occurrences of a coordinate', () => {
    // The dedup keeps one artifact per full coordinate but must union the
    // resolved edges of every occurrence; otherwise edges resolved against a
    // second workspace's targets would be silently dropped. Verified directly
    // on the dedup+normalize path so the edge targets need to be listed.
    const manifest = normalizeToMavenInstallJson(
      dedupArtifactsByCoord([
        mkArt('com.google.guava:guava:33.0.0-jre', 'guava', {
          deps: ['com.google.dagger:dagger'],
        }),
        mkArt('com.google.guava:guava:33.0.0-jre', 'guava', {
          deps: ['com.x:x'],
        }),
        mkArt('com.google.dagger:dagger:2.50', 'dagger'),
        mkArt('com.x:x:1.0', 'x'),
      ]),
    )
    expect(
      manifest.json.dependencies['com.google.guava:guava']?.sort(),
    ).toEqual(['com.google.dagger:dagger', 'com.x:x'])
    expect(manifest.prunedEdges).toEqual([])
  })

  it('drops malformed coordinates and prunes edges to artifacts that were not emitted', () => {
    const manifest = normalizeToMavenInstallJson([
      mkArt('malformed', 'missing-separator'),
      mkArt('com.example:too:many:segments:extra:1.0', 'too-many-segments'),
      mkArt('com.example:blank-version:', 'blank-version'),
      mkArt('com.example:valid:1.0', 'valid', {
        deps: ['com.example:missing'],
      }),
    ])

    expect(manifest.droppedArtifacts).toEqual([
      'malformed',
      'com.example:too:many:segments:extra:1.0',
      'com.example:blank-version:',
    ])
    expect(manifest.prunedEdges).toEqual([
      'com.example:valid -> com.example:missing',
    ])
    expect(manifest.json).toEqual({
      artifacts: { 'com.example:valid': { version: '1.0' } },
      dependencies: {},
    })
  })

  it('returns status:partial on a per-repo timeout but keeps the survivor', async () => {
    // Two candidates: first times out, second succeeds. The orchestrator
    // re-mints --output_user_root after the timeout and still writes the
    // survivor's manifest.
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: `## @@rules_jvm_external+//:extensions.bzl%maven:

Fetched repositories:
  - maven (imported by <root>)
  - maven_dev (imported by <root>)
`,
      stderr: '',
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({ artifacts: [], status: 'timeout', repoName: 'maven' }),
    )
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:after:1.0', 'after')],
        repoName: 'maven_dev',
      }),
    )
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      perRepoTimeoutMs: 60_000,
      verbose: true,
    })
    const queries = vi.mocked(runMetadataCqueryForRepo).mock.calls
    expect(queries).toHaveLength(2)
    const firstRoot = queries[0]?.[0].opts.outputUserRoot
    const survivorRoot = queries[1]?.[0].opts.outputUserRoot
    expect(survivorRoot).toEqual(expect.any(String))
    expect(survivorRoot).not.toBe(firstRoot)
    expect(log).toHaveBeenCalledWith(
      `[VERBOSE] minted fresh --output_user_root=${survivorRoot} after timeout`,
    )
    log.mockRestore()
    expect(result.status).toBe('partial')
    expect(result.artifactCount).toBe(1)
    expect(result.manifestPaths).toHaveLength(1)
    expect(
      Object.keys(
        (
          readNamedManifest(tmp, 'maven_dev_maven_install.json') as {
            artifacts: Record<string, unknown>
          }
        ).artifacts,
      ),
    ).toEqual(['com.example:after'])
  })

  it.each([
    {
      result: mkResult({ status: 'error' }),
      reason: 'cquery-error',
      status: 'hardFailure',
    },
    {
      result: mkResult({
        artifacts: [],
        unresolvedLabels: ['@maven//:missing'],
      }),
      reason: 'incomplete-graph',
      status: 'hardFailure',
    },
    {
      result: mkResult({
        artifacts: [
          mkArt('malformed', 'bad'),
          mkArt('g:a:1', 'a', { deps: ['g:missing'] }),
        ],
      }),
      reason: 'incomplete-graph',
      status: 'partial',
    },
  ])(
    'records $reason and reports $status for incomplete query output',
    async ({ reason, result: query, status }) => {
      vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(query)
      const result = await extractBazelToMaven({
        bazelFlags: undefined,
        bazelOutputBase: undefined,
        bazelRc: undefined,
        bin: undefined,
        cwd: tmp,
        out: tmp,
        outLayout: 'flat',
        verbose: true,
      })
      expect(result).toMatchObject({
        complete: false,
        status,
        workspaceOutcomes: [
          { hubs: [{ hub: 'maven', reason, state: 'failed' }] },
        ],
      })
    },
  )

  it('returns status:partial when a hub reports unresolved dependency edges', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
        status: 'partial',
        unresolvedLabels: ['@maven//:missing'],
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('partial')
    expect(result.manifestPaths).toHaveLength(1)
  })

  it('returns status:partial when cquery itself reported partial (no unresolved labels)', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
        status: 'partial',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('partial')
    expect(result.manifestPaths).toHaveLength(1)
  })

  it('keeps a generated manifest when the completeness summary cannot be written', async () => {
    const summary = path.join(
      tmp,
      '.socket-auto-manifest',
      'socket-bazel-manifest-summary.json',
    )
    mkdirSync(summary, { recursive: true })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({ artifacts: [mkArt('g:a:1', 'a')] }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })
    expect(result).toMatchObject({ artifactCount: 1, complete: true })
    expect(readManifest(tmp)).toMatchObject({
      artifacts: { 'g:a': { version: '1' } },
    })
  })

  it('cleans up the Python shim when a workspace query throws', async () => {
    const shim = path.join(tmp, 'python-shim')
    mkdirSync(shim)
    vi.mocked(provisionPythonShim).mockResolvedValueOnce({
      env: process.env,
      shimDir: shim,
    })
    vi.mocked(runMetadataCqueryForRepo).mockRejectedValueOnce(
      new Error('workspace query failed'),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })
    expect(result).toMatchObject({
      complete: false,
      status: 'hardFailure',
      manifestPaths: [],
    })
    expect(existsSync(shim)).toBe(false)
  })

  it('does not abort the walk when a hub manifest write fails', async () => {
    // Point `out` at a regular file so the manifest dir cannot be created;
    // the write throws and must be swallowed into a hub failure, not abort.
    const blocker = path.join(tmp, 'blocker')
    writeFileSync(blocker, '')
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: blocker,
      outLayout: 'flat',
      verbose: false,
    })
    // The only hub failed to write, so zero manifests + ecosystem present.
    expect(result.status).toBe('hardFailure')
    expect(result.manifestPaths).toEqual([])
  })

  it('applies the default walker prune policy even when the caller passes none (A)', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    const calls = vi.mocked(findWorkspaceRoots).mock.calls
    const call = calls[calls.length - 1]![0]
    const names = [...(call.ignoreDirNames ?? [])]
    expect(names).toContain('node_modules')
    expect(names).toContain('.git')
    expect(names).toContain('.socket-auto-manifest')
    expect(call.ignoreDirPrefixes).toContain('bazel-')
    expect(call.ignoreDirPrefixes).toContain('socket-bazel-')
  })

  it('extends (not replaces) the default prune policy with caller-supplied dirs', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      ignoreDirNames: new Set(['custom_dir']),
      ignoreDirPrefixes: ['gen-'],
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    const calls = vi.mocked(findWorkspaceRoots).mock.calls
    const call = calls[calls.length - 1]![0]
    const names = [...(call.ignoreDirNames ?? [])]
    expect(names).toEqual(
      expect.arrayContaining(['node_modules', 'custom_dir']),
    )
    expect(call.ignoreDirPrefixes).toEqual(
      expect.arrayContaining(['bazel-', 'gen-']),
    )
  })

  it('keeps only root-imported hubs, dropping transitive ruleset hubs (B)', async ({
    onTestFinished,
  }) => {
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    onTestFinished(() => log.mockRestore())
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: `## @@rules_jvm_external+//:extensions.bzl%maven:

Fetched repositories:
  - maven (imported by <root>)
  - rules_jvm_external_deps (imported by rules_jvm_external@6.7)
  - stardoc_maven (imported by stardoc@0.7.2)
`,
      stderr: '',
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('dropped rules_jvm_external_deps'),
    )
    expect(result.status).toBe('complete')
    // Only @maven is queried; the ruleset hubs are filtered out.
    expect(runMetadataCqueryForRepo).toHaveBeenCalledTimes(1)
    expect(vi.mocked(runMetadataCqueryForRepo).mock.calls[0]![0]).toMatchObject(
      { repoName: 'maven' },
    )
  })

  it('falls back to conventional probing when show_extension lists only non-root hubs (E)', async () => {
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: `## @@rules_jvm_external+//:extensions.bzl%maven:

Fetched repositories:
  - stardoc_maven (imported by stardoc@0.7.2)
`,
      stderr: '',
    })
    // All entries are non-root, so the filter yields zero kept hubs and the
    // probe fallback must still run. The probe accepts conventional @maven.
    vi.mocked(buildMavenProbeFor).mockReturnValue(async (name: string) => {
      if (name === 'maven') {
        return { code: 0, stdout: '@maven//:x\n', stderr: '' }
      }
      return {
        code: 1,
        stdout: '',
        stderr: "ERROR: No repository visible as '@x' from main repository\n",
      }
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('complete')
    expect(runMetadataCqueryForRepo).toHaveBeenCalledTimes(1)
    expect(vi.mocked(runMetadataCqueryForRepo).mock.calls[0]![0]).toMatchObject(
      { repoName: 'maven' },
    )
  })

  it('probes conventional hub names in WORKSPACE mode', async () => {
    vi.mocked(detectWorkspaceMode).mockReturnValue({
      bzlmod: false,
      workspace: true,
    })
    // Probe accepts the conventional `maven` hub; others return not-defined.
    vi.mocked(buildMavenProbeFor).mockReturnValue(async (name: string) => {
      if (name === 'maven') {
        return { code: 0, stdout: '@maven//:foo\n', stderr: '' }
      }
      return {
        code: 1,
        stdout: '',
        stderr: "ERROR: No repository visible as '@x' from main repository\n",
      }
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:custom:1.0', 'custom')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('complete')
    expect(result.artifactCount).toBe(1)
    expect(runMetadataCqueryForRepo).toHaveBeenCalledTimes(1)
    expect(vi.mocked(runMetadataCqueryForRepo).mock.calls[0]![0]).toMatchObject(
      { repoName: 'maven' },
    )
    // show_extension must NOT be called in pure WORKSPACE mode.
    expect(runBazelModShowMavenExtension).not.toHaveBeenCalled()
  })

  it('narrates the per-hub cquery under verbose without changing the outcome', async () => {
    const logSpy = vi.spyOn(logger, 'log').mockImplementation(() => logger)
    try {
      vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
        mkResult({
          artifacts: [mkArt('com.example:a:1.0', 'a')],
          repoName: 'maven',
        }),
      )
      const result = await extractBazelToMaven({
        bazelFlags: undefined,
        bazelOutputBase: undefined,
        bazelRc: undefined,
        bin: undefined,
        cwd: tmp,
        out: tmp,
        outLayout: 'flat',
        verbose: true,
      })
      expect(result.status).toBe('complete')
      const logged = logSpy.mock.calls.map(c => String(c[0])).join('\n')
      expect(logged).toMatch(/running metadata cquery for @maven/)
      expect(logged).toMatch(/status=ok.*->.*maven_install\.json/)
    } finally {
      logSpy.mockRestore()
    }
  })

  it('flags partial (never complete) when a probe is indeterminate but another hub succeeds', async () => {
    // WORKSPACE mode so the conventional-name probe runs. `maven` succeeds and
    // extracts; `maven_install` probe returns an unrecognized non-zero exit
    // (indeterminate). The run must be partial, never complete, and carry the
    // completeness signal.
    vi.mocked(detectWorkspaceMode).mockReturnValue({
      bzlmod: false,
      workspace: true,
    })
    vi.mocked(buildMavenProbeFor).mockReturnValue(async (name: string) => {
      if (name === 'maven') {
        return { code: 0, stdout: '@maven//:foo\n', stderr: '' }
      }
      if (name === 'maven_install') {
        // Unrecognized non-zero exit -> indeterminate.
        return { code: 1, stdout: '', stderr: 'bazel internal error\n' }
      }
      return {
        code: 1,
        stdout: '',
        stderr: "ERROR: No repository visible as '@x' from main repository\n",
      }
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('partial')
    expect(result.complete).toBe(false)
    expect(result.manifestPaths).toHaveLength(1)
    // The indeterminate hub is recorded in the completeness signal.
    const hubStates = result.workspaceOutcomes.flatMap(w =>
      w.hubs.map(h => h.state),
    )
    expect(hubStates).toContain('indeterminate')
  })

  it('hard-fails (never complete) when the only probe is indeterminate and nothing extracts', async () => {
    vi.mocked(detectWorkspaceMode).mockReturnValue({
      bzlmod: false,
      workspace: true,
    })
    // Every conventional name probe returns an unrecognized non-zero exit.
    vi.mocked(buildMavenProbeFor).mockReturnValue(async () => ({
      code: 1,
      stdout: '',
      stderr: 'bazel internal error\n',
    }))
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    // Nothing analyzable was produced, but a probe was indeterminate, so this
    // is a hard failure, NOT noEcosystem (which would imply "no Maven here").
    expect(result.status).toBe('hardFailure')
    expect(result.complete).toBe(false)
  })

  it('skips emitting a hub manifest when a committed lockfile already covers it', async ({
    onTestFinished,
  }) => {
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    onTestFinished(() => log.mockRestore())
    // A committed maven_install.json under the workspace means the server-side
    // walker already ingests it; the CLI must NOT re-emit a synthetic copy.
    writeFileSync(
      path.join(tmp, 'maven_install.json'),
      JSON.stringify({ artifacts: {}, dependencies: {} }),
      'utf8',
    )
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })
    // The hub was skipped, so no synthetic manifest and the cquery never runs.
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('skipped (committed lockfile'),
    )
    expect(result.manifestPaths).toHaveLength(0)
    expect(runMetadataCqueryForRepo).not.toHaveBeenCalled()
    const skipped = result.workspaceOutcomes.flatMap(w =>
      w.hubs.filter(h => h.state === 'skipped-lockfile').map(h => h.hub),
    )
    expect(skipped).toContain('maven')
  })

  it('extracts the root hub even when a nested dir holds a maven_install.json (no any-depth match)', async () => {
    // The root @maven is UNCOVERED: there is no maven_install.json directly in
    // the workspace root. A nested fixture/example holds its own
    // maven_install.json, which covers ITS workspace, not the root hub. An
    // any-depth gate would wrongly judge the root hub covered, skip its
    // synthetic emit, and silently drop its distinct coordinates. The gate is
    // depth-0, so the root hub must still be extracted.
    const nested = path.join(tmp, 'examples', 'nested')
    mkdirSync(nested, { recursive: true })
    writeFileSync(
      path.join(nested, 'maven_install.json'),
      JSON.stringify({ artifacts: {}, dependencies: {} }),
      'utf8',
    )
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:rootonly:1.0', 'rootonly')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    // The root hub was NOT skipped: cquery ran and the synthetic manifest
    // carrying the root's distinct coordinate was emitted.
    expect(runMetadataCqueryForRepo).toHaveBeenCalledTimes(1)
    expect(result.manifestPaths).toHaveLength(1)
    const manifest = readManifest(tmp) as {
      artifacts: Record<string, { version: string }>
    }
    expect(Object.keys(manifest.artifacts)).toEqual(['com.example:rootonly'])
    const skipped = result.workspaceOutcomes.flatMap(w =>
      w.hubs.filter(h => h.state === 'skipped-lockfile').map(h => h.hub),
    )
    expect(skipped).toEqual([])
  })

  it('reports complete:true with zero synthetic manifests when every hub is covered by a committed root-level lockfile', async () => {
    // A committed maven_install.json sits directly in the workspace root, so
    // the only discovered hub is covered. The CLI writes zero synthetic
    // manifests and the run must headline complete:true.
    writeFileSync(
      path.join(tmp, 'maven_install.json'),
      JSON.stringify({ artifacts: {}, dependencies: {} }),
      'utf8',
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('complete')
    expect(result.complete).toBe(true)
    expect(result.manifestPaths).toHaveLength(0)
    expect(runMetadataCqueryForRepo).not.toHaveBeenCalled()
    // The emitted completeness summary also headlines complete:true.
    const summary = JSON.parse(
      readFileSync(
        path.join(
          tmp,
          '.socket-auto-manifest',
          'socket-bazel-manifest-summary.json',
        ),
        'utf8',
      ),
    ) as { complete: boolean; status: string }
    expect(summary.complete).toBe(true)
    expect(summary.status).toBe('complete')
  })

  it('keeps the successful manifest when another hub cannot write its output', async () => {
    const output = path.join(tmp, '.socket-auto-manifest')
    mkdirSync(path.join(output, 'maven_install.json'), { recursive: true })
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValueOnce({
      code: 0,
      stderr: '',
      stdout: SHOW_EXT_HUB_ONLY + '  - maven_dev (imported by <root>)\n',
    })
    vi.mocked(runMetadataCqueryForRepo)
      .mockResolvedValueOnce(
        mkResult({ artifacts: [mkArt('com.example:a:1.0', 'a')] }),
      )
      .mockResolvedValueOnce(
        mkResult({
          artifacts: [
            mkArt('com.example:b:1.0', 'b', { sourceRepo: 'maven_dev' }),
          ],
          repoName: 'maven_dev',
        }),
      )

    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })

    expect(result).toMatchObject({
      artifactCount: 1,
      complete: false,
      manifestPaths: [path.join(output, 'maven_dev_maven_install.json')],
      status: 'partial',
      workspaceOutcomes: [
        {
          hubs: expect.arrayContaining([
            { hub: 'maven', reason: 'manifest-write-failed', state: 'failed' },
            expect.objectContaining({ hub: 'maven_dev' }),
          ]),
        },
      ],
    })
    expect(
      readNamedManifest(tmp, 'maven_dev_maven_install.json'),
    ).toMatchObject({
      artifacts: { 'com.example:b': { version: '1.0' } },
    })
  })

  it('does not treat a prior-run synthetic manifest in the output dir as a committed lockfile', async () => {
    // A previous run left a synthetic maven_install.json inside the output dir
    // (.socket-auto-manifest). A later run must NOT read it as a committed
    // lockfile and skip the hub; it must re-extract.
    const outputDir = path.join(tmp, '.socket-auto-manifest')
    mkdirSync(outputDir, { recursive: true })
    writeFileSync(
      path.join(outputDir, 'maven_install.json'),
      JSON.stringify({ artifacts: {}, dependencies: {} }),
      'utf8',
    )
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    // The stale synthetic file did not gate the hub: cquery ran and a manifest
    // was emitted.
    expect(runMetadataCqueryForRepo).toHaveBeenCalledTimes(1)
    expect(result.manifestPaths).toHaveLength(1)
    const skipped = result.workspaceOutcomes.flatMap(w =>
      w.hubs.filter(h => h.state === 'skipped-lockfile').map(h => h.hub),
    )
    expect(skipped).toEqual([])
  })

  it('rebuilds a manifest when the standalone output is the workspace directory', async () => {
    const manifest = path.join(tmp, 'maven_install.json')
    writeFileSync(manifest, JSON.stringify({ artifacts: {}, dependencies: {} }))
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )

    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'standalone',
      verbose: false,
    })

    expect(runMetadataCqueryForRepo).toHaveBeenCalledOnce()
    expect(result.manifestPaths).toEqual([manifest])
    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toMatchObject({
      artifacts: { 'com.example:a': { version: '1.0' } },
    })
  })

  it('maps a hub named maven to maven_install.json for the committed-lockfile gate', async () => {
    // The default `maven` hub is covered by a committed `maven_install.json`.
    writeFileSync(
      path.join(tmp, 'maven_install.json'),
      JSON.stringify({ artifacts: {}, dependencies: {} }),
      'utf8',
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(runMetadataCqueryForRepo).not.toHaveBeenCalled()
    const skipped = result.workspaceOutcomes.flatMap(w =>
      w.hubs.filter(h => h.state === 'skipped-lockfile').map(h => h.hub),
    )
    expect(skipped).toContain('maven')
  })

  it('maps a non-default hub to <hub>_maven_install.json for the committed-lockfile gate', async () => {
    // A non-default hub `maven_dev` is covered only by a committed file named
    // `maven_dev_maven_install.json`. A bare `maven_install.json` must NOT
    // cover it, and the prefixed file must.
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: `## @@rules_jvm_external+//:extensions.bzl%maven:

Fetched repositories:
  - maven_dev (imported by <root>)
`,
      stderr: '',
    })
    writeFileSync(
      path.join(tmp, 'maven_dev_maven_install.json'),
      JSON.stringify({ artifacts: {}, dependencies: {} }),
      'utf8',
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(runMetadataCqueryForRepo).not.toHaveBeenCalled()
    const skipped = result.workspaceOutcomes.flatMap(w =>
      w.hubs.filter(h => h.state === 'skipped-lockfile').map(h => h.hub),
    )
    expect(skipped).toContain('maven_dev')
  })

  it('flags partial (never complete) when show_extension fails to evaluate the module graph but a probed hub extracts', async ({
    onTestFinished,
  }) => {
    const log = vi.spyOn(logger, 'log').mockReturnValue(logger)
    onTestFinished(() => log.mockRestore())
    // show_extension hit a genuine module-graph EVALUATION failure (not merely
    // "rules_jvm_external isn't a dependency"): authoritative hub enumeration
    // is indeterminate, so custom-named hubs may have been missed. The
    // conventional probe still finds @maven and extracts it, but the run must
    // be partial — never silently complete.
    // NOTE: exact bazel stderr wording for an eval failure should be confirmed
    // against a live bazel run (sandbox blocks bazel here).
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 1,
      stdout: '',
      stderr:
        "ERROR: Error evaluating MODULE.bazel: name 'PYTHON_VERSION' is not defined\n",
    })
    vi.mocked(buildMavenProbeFor).mockReturnValue(async (name: string) => {
      if (name === 'maven') {
        return { code: 0, stdout: '@maven//:foo\n', stderr: '' }
      }
      return {
        code: 1,
        stdout: '',
        stderr: "ERROR: No repository visible as '@x' from main repository\n",
      }
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('hub enumeration is indeterminate'),
    )
    expect(result.status).toBe('partial')
    expect(result.complete).toBe(false)
    expect(result.manifestPaths).toHaveLength(1)
    // The failed enumeration is recorded as an indeterminate hub outcome.
    const hubStates = result.workspaceOutcomes.flatMap(w =>
      w.hubs.map(h => h.state),
    )
    expect(hubStates).toContain('indeterminate')
  })

  it('stays complete when show_extension runs cleanly and finds no maven extension (legitimate not-defined)', async () => {
    // show_extension ran fine (code 0) but the report has no maven section, so
    // the parse yields zero hubs. This is the legitimate "no maven extension
    // defined" case — NOT an execution failure. The conventional probe then
    // finds @maven and extracts it; the run is complete (no indeterminate
    // enumeration outcome).
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: 'No extensions defined.\n',
      stderr: '',
    })
    vi.mocked(buildMavenProbeFor).mockReturnValue(async (name: string) => {
      if (name === 'maven') {
        return { code: 0, stdout: '@maven//:foo\n', stderr: '' }
      }
      return {
        code: 1,
        stdout: '',
        stderr: "ERROR: No repository visible as '@x' from main repository\n",
      }
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('complete')
    expect(result.complete).toBe(true)
    const hubStates = result.workspaceOutcomes.flatMap(w =>
      w.hubs.map(h => h.state),
    )
    expect(hubStates).not.toContain('indeterminate')
  })

  it('reports noEcosystem (never hard-fails) when show_extension exits non-zero on a no-Maven bzlmod repo and nothing extracts', async ({
    onTestFinished,
  }) => {
    const log = vi.spyOn(logger, 'info').mockReturnValue(logger)
    onTestFinished(() => log.mockRestore())
    // `bazel mod show_extension @rules_jvm_external//:extensions.bzl%maven`
    // exits non-zero on EVERY bzlmod repo that doesn't depend on
    // rules_jvm_external — its argument resolution throws before any Starlark
    // runs. This generic non-zero exit (no eval-failure signature) is the
    // common no-Maven case, NOT a failed enumeration. With no probed hub
    // populating, the run is a clean noEcosystem — it must NOT hard-fail, which
    // would abort the user's entire `scan create --auto-manifest`.
    // NOTE: exact bazel stderr wording should be confirmed against a live bazel
    // run (sandbox blocks bazel here).
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 1,
      stdout: '',
      stderr:
        "ERROR: In extension argument '@rules_jvm_external//:extensions.bzl%maven': module 'rules_jvm_external' is not a dependency of the root module\n",
    })
    vi.mocked(buildMavenProbeFor).mockReturnValue(async () => ({
      code: 1,
      stdout: '',
      stderr: "ERROR: No repository visible as '@x' from main repository\n",
    }))
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: true,
    })
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('failureCategory=no-supported-ecosystem'),
    )
    expect(result.status).toBe('noEcosystem')
    expect(result.complete).toBe(false)
    // No hub was flagged indeterminate: the non-zero exit was correctly read as
    // "no maven extension here", not a failed enumeration.
    const hubStates = result.workspaceOutcomes.flatMap(w =>
      w.hubs.map(h => h.state),
    )
    expect(hubStates).not.toContain('indeterminate')
  })

  it('hard-fails (never complete) when show_extension fails to evaluate the module graph and nothing extracts', async () => {
    // A genuine module-graph evaluation failure (Starlark eval error / unbound
    // name) leaves hub enumeration indeterminate. With no probed hub
    // populating, nothing analyzable was produced — and because enumeration was
    // indeterminate this is NOT a clean "no Maven here", so it must be a hard
    // failure, never complete and never silently noEcosystem.
    // NOTE: exact bazel stderr wording should be confirmed against a live bazel
    // run (sandbox blocks bazel here).
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 1,
      stdout: '',
      stderr:
        "ERROR: Error evaluating MODULE.bazel: name 'pip' is not defined\n",
    })
    vi.mocked(buildMavenProbeFor).mockReturnValue(async () => ({
      code: 1,
      stdout: '',
      stderr: "ERROR: No repository visible as '@x' from main repository\n",
    }))
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('hardFailure')
    expect(result.complete).toBe(false)
    const hubStates = result.workspaceOutcomes.flatMap(w =>
      w.hubs.map(h => h.state),
    )
    expect(hubStates).toContain('indeterminate')
  })

  it('never reports complete when one workspace fails to load while another extracts', async () => {
    // Two workspaces: the first loads and extracts cleanly; the second throws
    // on load (e.g. an unreadable MODULE.bazel). A load failure is NOT "no
    // Maven here" — the run must be partial (a manifest was written), never
    // complete.
    const nested = path.join(tmp, 'broken')
    mkdirSync(nested, { recursive: true })
    vi.mocked(findWorkspaceRoots).mockReturnValue([tmp, nested])
    vi.mocked(detectWorkspaceMode).mockImplementation((root: string) => {
      if (root === nested) {
        throw new Error('unbound variable in MODULE.bazel')
      }
      return { bzlmod: true, workspace: false }
    })
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('partial')
    expect(result.complete).toBe(false)
    expect(result.manifestPaths).toHaveLength(1)
    const loadFailed = result.workspaceOutcomes.filter(w => w.load === 'failed')
    expect(loadFailed).toHaveLength(1)
  })

  it('hard-fails (never complete) when the only workspace fails to load', async () => {
    // A single workspace that cannot be read produces zero manifests. This is
    // a load failure, not noEcosystem — it must be a hard failure, never
    // complete and never silently "no Maven here".
    vi.mocked(detectWorkspaceMode).mockImplementation(() => {
      throw new Error('unbound variable in MODULE.bazel')
    })
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('hardFailure')
    expect(result.complete).toBe(false)
    expect(result.manifestPaths).toEqual([])
  })

  it('still queries a discovered hub when its lockfile directory cannot be listed', async () => {
    const missing = path.join(tmp, 'workspace-removed-after-discovery')
    vi.mocked(findWorkspaceRoots).mockReturnValue([missing])
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })

    expect(result.manifestPaths).toHaveLength(1)
    expect(runMetadataCqueryForRepo).toHaveBeenCalledOnce()
  })

  it('still emits a synthetic manifest when no committed lockfile covers the hub', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.manifestPaths).toHaveLength(1)
    expect(runMetadataCqueryForRepo).toHaveBeenCalledTimes(1)
  })

  it('writes a completeness summary carrying the machine-readable signal', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
        status: 'partial',
        unresolvedLabels: ['@maven//:missing'],
      }),
    )
    const result = await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(result.status).toBe('partial')
    const summary = JSON.parse(
      readFileSync(
        path.join(
          tmp,
          '.socket-auto-manifest',
          'socket-bazel-manifest-summary.json',
        ),
        'utf8',
      ),
    ) as { complete: boolean; status: string; workspaces: unknown[] }
    expect(summary.complete).toBe(false)
    expect(summary.status).toBe('partial')
    expect(Array.isArray(summary.workspaces)).toBe(true)
  })

  it('writes maven_install.json into .socket-auto-manifest in flat layout', async () => {
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValueOnce(
      mkResult({
        artifacts: [mkArt('com.example:a:1.0', 'a')],
        repoName: 'maven',
      }),
    )
    await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: tmp,
      outLayout: 'flat',
      verbose: false,
    })
    expect(
      existsSync(path.join(tmp, '.socket-auto-manifest', 'maven_install.json')),
    ).toBe(true)
  })
})

describe('normalizeToMavenInstallJson', () => {
  it('dedupes exact duplicate coordinates without failing', () => {
    const result = normalizeToMavenInstallJson([
      {
        deps: [],
        mavenCoordinates: 'com.google.guava:guava:33.0.0-jre',
        ruleKind: 'jvm_import',
        ruleName: 'com_google_guava_guava',
      },
      {
        deps: [],
        mavenCoordinates: 'com.google.guava:guava:33.0.0-jre',
        ruleKind: 'jvm_import',
        ruleName: 'com_google_guava_guava',
      },
    ])
    expect(Object.keys(result.json.artifacts)).toEqual([
      'com.google.guava:guava',
    ])
  })

  it('fails on conflicting versions for the same group:artifact', () => {
    expect(() =>
      normalizeToMavenInstallJson([
        {
          deps: [],
          mavenCoordinates: 'com.example:lib:1.0',
          ruleKind: 'jvm_import',
          ruleName: 'a',
        },
        {
          deps: [],
          mavenCoordinates: 'com.example:lib:2.0',
          ruleKind: 'jvm_import',
          ruleName: 'b',
        },
      ]),
    ).toThrow(/Conflicting versions/)
  })

  it('emits no shasums key on artifacts', () => {
    const result = normalizeToMavenInstallJson([
      {
        deps: [],
        mavenCoordinates: 'com.example:lib:1.0',
        ruleKind: 'jvm_import',
        ruleName: 'a',
      },
    ])
    expect(result.json.artifacts['com.example:lib']).toEqual({ version: '1.0' })
    expect(result.json.artifacts['com.example:lib']).not.toHaveProperty(
      'shasums',
    )
  })

  it('emits a closed graph: all edges between emitted artifacts survive', () => {
    const result = normalizeToMavenInstallJson([
      {
        deps: ['com.google.guava:failureaccess'],
        mavenCoordinates: 'com.google.guava:guava:33.0.0-jre',
        ruleKind: 'jvm_import',
        ruleName: 'com_google_guava_guava',
      },
      {
        deps: [],
        mavenCoordinates: 'com.google.guava:failureaccess:1.0.2',
        ruleKind: 'jvm_import',
        ruleName: 'com_google_guava_failureaccess',
      },
    ])
    expect(result.json.dependencies['com.google.guava:guava']).toEqual([
      'com.google.guava:failureaccess',
    ])
    expect(result.droppedArtifacts).toEqual([])
    expect(result.prunedEdges).toEqual([])
  })

  it('keeps the :aar packaging segment on the artifact key', () => {
    const result = normalizeToMavenInstallJson([
      {
        deps: [],
        mavenCoordinates: 'androidx.test:monitor:aar:1.7.2',
        ruleKind: 'aar_import',
        ruleName: 'androidx_test_monitor',
      },
    ])
    expect(Object.keys(result.json.artifacts)).toEqual([
      'androidx.test:monitor:aar',
    ])
  })

  it('does not carry dependency edges from a malformed artifact into the graph', () => {
    const result = normalizeToMavenInstallJson([
      {
        deps: ['com.example:target'],
        mavenCoordinates: 'com.example:broken:',
        ruleKind: 'jvm_import',
        ruleName: 'broken',
      },
      {
        deps: [],
        mavenCoordinates: 'com.example:target:1.0',
        ruleKind: 'jvm_import',
        ruleName: 'target',
      },
    ])
    expect(Object.keys(result.json.artifacts)).toEqual(['com.example:target'])
    expect(result.json.dependencies['com.example:broken']).toBeUndefined()
  })

  it('skips a malformed coordinate (empty version) and reports it as dropped', () => {
    const result = normalizeToMavenInstallJson([
      {
        deps: [],
        // `g:a:` strips to the valid-shaped key `g:a` but an empty version.
        mavenCoordinates: 'com.example:lib:',
        ruleKind: 'jvm_import',
        ruleName: 'a',
      },
    ])
    expect(Object.keys(result.json.artifacts)).toEqual([])
    expect(result.droppedArtifacts).toEqual(['com.example:lib:'])
  })

  it('prunes dependency edges whose target artifact has a malformed coordinate', () => {
    const result = normalizeToMavenInstallJson([
      {
        deps: ['com.example:broken'],
        mavenCoordinates: 'com.example:source:1.0',
        ruleKind: 'jvm_import',
        ruleName: 'source',
      },
      {
        deps: [],
        mavenCoordinates: 'com.example:broken:',
        ruleKind: 'jvm_import',
        ruleName: 'broken',
      },
    ])

    expect(result.droppedArtifacts).toContain('com.example:broken:')
    expect(result.prunedEdges).toContain(
      'com.example:source -> com.example:broken',
    )
    expect(result.json.dependencies['com.example:source']).toBeUndefined()
  })

  it('prunes a dangling edge whose target was never emitted and reports it', () => {
    const result = normalizeToMavenInstallJson([
      {
        // Target `g:a:` is malformed and dropped, so the inbound edge dangles.
        deps: ['com.example:lib'],
        mavenCoordinates: 'com.example:consumer:1.0',
        ruleKind: 'jvm_import',
        ruleName: 'consumer',
      },
      {
        deps: [],
        mavenCoordinates: 'com.example:lib:',
        ruleKind: 'jvm_import',
        ruleName: 'lib',
      },
    ])
    expect(result.json.dependencies['com.example:consumer']).toBeUndefined()
    expect(result.prunedEdges).toEqual([
      'com.example:consumer -> com.example:lib',
    ])
    expect(result.droppedArtifacts).toEqual(['com.example:lib:'])
  })
})

describe('fixture-driven write-output', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'sock-bazel-write-'))
    vi.mocked(detectWorkspaceMode).mockReturnValue({
      bzlmod: true,
      workspace: false,
    })
    vi.mocked(findWorkspaceRoots).mockReturnValue([tmp])
    vi.mocked(runBazelModShowMavenExtension).mockResolvedValue({
      code: 0,
      stdout: SHOW_EXT_HUB_ONLY,
      stderr: '',
    })
    vi.mocked(runMetadataCqueryForRepo).mockReset()
    vi.mocked(runMetadataCqueryForRepo).mockResolvedValue(
      mkResult({
        artifacts: [mkArt('com.example:lib:1.0', 'lib')],
        repoName: 'maven',
      }),
    )
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('does not emit any .socket.facts.json file (Maven path is BOM-only)', async () => {
    const outDir = path.join(tmp, 'out')
    mkdirSync(outDir, { recursive: true })
    // Sanity: ensure unrelated files in out/ are not touched.
    writeFileSync(path.join(outDir, 'README.md'), '')
    await extractBazelToMaven({
      bazelFlags: undefined,
      bazelOutputBase: undefined,
      bazelRc: undefined,
      bin: undefined,
      cwd: tmp,
      out: outDir,
      outLayout: 'flat',
      verbose: false,
    })
    expect(
      existsSync(
        path.join(outDir, '.socket-auto-manifest', '.socket.facts.json'),
      ),
    ).toBe(false)
    expect(
      existsSync(
        path.join(outDir, '.socket-auto-manifest', 'maven_install.json'),
      ),
    ).toBe(true)
  })
})

it('reports a missing Bazel workspace without creating a manifest', async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'socket-bazel-missing-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const cwd = path.join(root, 'missing')
  vi.mocked(findWorkspaceRoots).mockReturnValueOnce([])
  const result = await extractBazelToMaven({
    cwd,
    out: path.join(root, 'out'),
    bazelFlags: undefined,
    bazelOutputBase: undefined,
    bazelRc: undefined,
    bin: undefined,
    verbose: false,
  })
  expect(result.artifactCount).toBe(0)
  expect(existsSync(path.join(root, 'out', 'maven_install.json'))).toBe(false)
})

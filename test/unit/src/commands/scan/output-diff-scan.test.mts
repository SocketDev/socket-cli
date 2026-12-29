import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  handleDiffScan,
  handlePrDiffScan,
} from '../../../../../src/commands/scan/handle-diff-scan.mts'
import { outputDiffScan } from '../../../../../src/commands/scan/output-diff-scan.mts'
import { setCiExitCodePolicy } from '../../../../../src/utils/ci-exit-code.mts'
import { logger } from '../../../../../src/utils/logger.mts'

const { postSlack } = vi.hoisted(() => ({ postSlack: vi.fn() }))
vi.mock('../../../../../src/utils/api.mts', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../../../../src/utils/api.mts')
  >()),
  apiFetch: postSlack,
}))

const fetchDiffScan = vi.hoisted(() => vi.fn())

vi.mock('../../../../../src/commands/scan/fetch-diff-scan.mts', () => ({
  fetchDiffScan,
}))

vi.mock('../../../../../src/utils/logger.mts', () => ({
  logger: {
    error: vi.fn(),
    fail: vi.fn(),
    group: vi.fn(),
    groupEnd: vi.fn(),
    info: vi.fn(),
    log: vi.fn(),
    success: vi.fn(),
  },
}))

function createManyArtifacts() {
  return Array.from({ length: 12 }, (_, i) => ({
    type: 'npm',
    name: `package-${i}`,
    version: '1.0.0',
  }))
}

const diff = {
  diff_scan: {
    id: 'diff-id',
    after_full_scan: { id: 'after' },
    artifacts: {
      added: [],
      removed: [],
      replaced: [],
      unchanged: [
        {
          type: 'npm',
          name: 'left-pad',
          version: '1.0.0',
          alerts: [{ action: 'error', type: 'test-alert', key: 'alert-1' }],
        },
      ],
      updated: [],
    },
    before_full_scan: { id: 'before' },
    html_url: '',
  },
}

describe('outputDiffScan strict blocking', () => {
  afterEach(() => {
    process.exitCode = 0
    setCiExitCodePolicy(undefined)
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('uses the report links from the server and prints a plain ID without a link', async () => {
    const url = 'https://reports.example.org/scan?q=1&b=2#details'
    const data = {
      diff_scan: {
        ...diff.diff_scan,
        before_full_scan: { id: 'before', html_url: url },
        html_url: 'https://reports.example.org/diff#view',
      },
    }
    await outputDiffScan({ ok: true, data } as never, {
      depth: 0,
      file: '',
      outputKind: 'markdown',
      strictBlocking: false,
    })
    expect(logger.log).toHaveBeenCalledWith(`- [before](${url})`)
    expect(logger.log).toHaveBeenCalledWith('- after')
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('(https://reports.example.org/diff#view)'),
    )
  })

  it('keeps the blocking verdict when the SARIF filter leaves no results', async () => {
    await outputDiffScan(
      { ok: true, data: diff },
      {
        depth: 0,
        file: '',
        outputKind: 'json',
        strictBlocking: true,
        sarif: true,
        includeSarifAlert: () => false,
      },
    )
    const [report] = vi.mocked(logger.log).mock.calls[0]!
    expect(JSON.parse(String(report)).runs[0].results).toEqual([])
    expect(process.exitCode).toBe(1)
  })

  it('preserves a facts file linked to the filtered SARIF destination', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'diff-sarif-'))
    try {
      const facts = path.join(folder, 'facts.json')
      const file = path.join(folder, 'diff.sarif')
      await writeFile(facts, '{}')
      await link(facts, file)
      await outputDiffScan(
        { ok: true, data: diff },
        {
          depth: 0,
          file,
          outputKind: 'json',
          strictBlocking: false,
          sarif: true,
          includeSarifAlert: () => true,
        },
      )
      expect(await readFile(facts, 'utf8')).toBe('{}')
      expect(process.exitCode).toBe(3)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('evaluates the server-side PR diff created from the exact scan IDs', async () => {
    fetchDiffScan.mockResolvedValue({
      ok: true,
      data: {
        diff_scan: {
          ...diff.diff_scan,
          artifacts: {
            ...diff.diff_scan.artifacts,
            added: diff.diff_scan.artifacts.unchanged,
            unchanged: [],
          },
        },
      },
    })
    await handlePrDiffScan({
      id1: 'before',
      id2: 'after',
      orgSlug: 'example',
      outputKind: 'json',
    })
    expect(fetchDiffScan).toHaveBeenCalledWith({
      id1: 'before',
      id2: 'after',
      orgSlug: 'example',
    })
    expect(process.exitCode).toBe(1)
  })

  it('applies strict blocking to the PR gate, provider outcome, and JSON', async () => {
    fetchDiffScan.mockResolvedValue({
      ok: true,
      data: {
        diff_scan: { ...diff.diff_scan, id: 'diff-id' },
      },
    })
    const onDiffReport = vi.fn()

    await handlePrDiffScan({
      id1: 'before',
      id2: 'after',
      onDiffReport,
      orgSlug: 'example',
      outputKind: 'json',
      strictBlocking: true,
    })

    expect(process.exitCode).toBe(1)
    expect(onDiffReport).toHaveBeenCalledWith(
      'diff-id',
      {
        blocking: true,
        incomplete: false,
        reportUrl: null,
      },
      expect.any(Object),
      expect.any(Function),
    )
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('"decision": "fail"'),
    )
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('"unchanged_alerts": ['),
    )
  })

  it('fails for new blocking alerts in ordinary diff mode', async () => {
    const changed = structuredClone(diff)
    changed.diff_scan.artifacts.added.push({
      type: 'npm',
      name: 'new-package',
      version: '1.0.0',
      alerts: [{ action: 'error', type: 'test-alert', key: 'alert-2' }],
    })
    await outputDiffScan({ ok: true, data: changed } as never, {
      depth: 0,
      file: '',
      outputKind: 'json',
      strictBlocking: false,
    })
    expect(process.exitCode).toBe(1)
  })

  it('preserves the blocking gate while writing SARIF', async () => {
    const changed = structuredClone(diff)
    changed.diff_scan.artifacts.added.push({
      type: 'npm',
      name: 'new-package',
      version: '1.0.0',
      alerts: [{ action: 'error', type: 'test-alert', key: 'alert-2' }],
    })
    await outputDiffScan({ ok: true, data: changed } as never, {
      depth: 0,
      file: '',
      outputKind: 'json',
      sarif: true,
      strictBlocking: false,
    })
    expect(process.exitCode).toBe(1)
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('"version": "2.1.0"'),
    )
  })

  it.each([
    { outputKind: 'json' },
    { outputKind: 'markdown' },
    { outputKind: 'json', sarif: true },
  ] as const)(
    'rejects incomplete diffs in every output mode (%j)',
    async options => {
      const data = {
        ...diff,
        incomplete: true,
        diff_scan: {
          ...diff.diff_scan,
          artifacts: {
            ...diff.diff_scan.artifacts,
            added: diff.diff_scan.artifacts.unchanged,
          },
        },
      }
      await outputDiffScan({ ok: true, data } as never, {
        depth: 0,
        file: '',
        strictBlocking: false,
        ...options,
      })

      expect(process.exitCode).toBe(3)
    },
  )

  it('reports partial PR comparisons to the provider without evaluating findings', async () => {
    const partial = structuredClone(diff)
    Reflect.deleteProperty(partial.diff_scan.artifacts, 'added')
    fetchDiffScan.mockResolvedValue({ ok: true, data: partial })
    const onDiffReport = vi.fn()

    await handlePrDiffScan({
      id1: 'before',
      id2: 'after',
      ignoreCommands: [{ author: 'maintainer', commentId: 1, ignoreAll: true }],
      onDiffReport,
      orgSlug: 'example',
      outputKind: 'json',
      strictBlocking: true,
    })

    expect(process.exitCode).toBe(3)
    expect(onDiffReport).toHaveBeenCalledWith(
      'diff-id',
      {
        blocking: false,
        incomplete: true,
        reportUrl: null,
      },
      expect.any(Object),
      expect.any(Function),
    )
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('"key": "alert-1"'),
    )
  })

  it('writes available findings when the server omits a diff group', async () => {
    const partial = structuredClone(diff)
    Reflect.deleteProperty(partial.diff_scan.artifacts, 'added')
    const dir = await mkdtemp(path.join(os.tmpdir(), 'socket-diff-sarif-'))
    try {
      const file = path.join(dir, 'diff.sarif')
      fetchDiffScan.mockResolvedValue({ ok: true, data: partial })
      await handleDiffScan({
        id1: 'before',
        id2: 'after',
        orgSlug: 'example',
        depth: 0,
        file,
        outputKind: 'json',
        sarif: true,
        strictBlocking: true,
      })
      const report = JSON.parse(await readFile(file, 'utf8'))
      expect(process.exitCode).toBe(3)
      expect(report.runs[0].invocations[0]).toMatchObject({
        executionSuccessful: false,
        toolExecutionNotifications: [
          { message: { text: expect.stringContaining('artifacts.added') } },
        ],
      })
      expect(report.runs[0].results).toHaveLength(1)
      expect(logger.log).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  })

  it('returns an infrastructure failure when standalone SARIF output cannot be written', async () => {
    await outputDiffScan({ ok: true, data: diff } as never, {
      depth: 0,
      file: os.tmpdir(),
      outputKind: 'json',
      sarif: true,
      strictBlocking: false,
    })
    expect(process.exitCode).toBe(3)
    expect(logger.fail).toHaveBeenCalledOnce()
  })

  it('passes the PR URL to diff scan creation', async () => {
    fetchDiffScan.mockResolvedValue({
      ok: true,
      data: {
        diff_scan: {
          id: 'diff-id',
          before_full_scan: { id: 'before' },
          after_full_scan: { id: 'after' },
          artifacts: { added: [], updated: [], replaced: [] },
          html_url: null,
        },
      },
    })

    await handlePrDiffScan({
      externalHref: 'https://github.com/example/project/pull/42',
      id1: 'before',
      id2: 'after',
      orgSlug: 'example',
      outputKind: 'json',
    })

    expect(fetchDiffScan).toHaveBeenCalledWith({
      externalHref: 'https://github.com/example/project/pull/42',
      id1: 'before',
      id2: 'after',
      orgSlug: 'example',
    })
  })

  it('fails when an unchanged alert blocks under strict mode', async () => {
    await outputDiffScan({ ok: true, data: diff } as never, {
      depth: 0,
      file: '',
      outputKind: 'json',
      strictBlocking: true,
    })
    expect(process.exitCode).toBe(1)
  })

  it('does not fail on unchanged blocking alerts by default', async () => {
    await outputDiffScan({ ok: true, data: diff } as never, {
      depth: 0,
      file: '',
      outputKind: 'json',
      strictBlocking: false,
    })
    expect(process.exitCode).toBe(0)
  })

  it('does not fail when unchanged alerts are nonblocking', async () => {
    const nonBlocking = structuredClone(diff)
    nonBlocking.diff_scan.artifacts.unchanged[0]!.alerts![0]!.action = 'warn'
    await outputDiffScan({ ok: true, data: nonBlocking } as never, {
      depth: 0,
      file: '',
      outputKind: 'json',
      strictBlocking: true,
    })
    expect(process.exitCode).toBe(0)
  })
})

describe('diff scan report formats', () => {
  let temporaryDirectory: string | undefined

  afterEach(async () => {
    process.exitCode = 0
    vi.clearAllMocks()
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { force: true, recursive: true })
      temporaryDirectory = undefined
    }
  })

  const jsonOptions = {
    depth: 0,
    file: '-',
    outputKind: 'json',
    strictBlocking: true,
  } as const

  it('shares all report fields and keeps the raw scan in standard JSON', async () => {
    const data = {
      diff_scan: {
        ...diff.diff_scan,
        before_full_scan: {
          id: 'before',
          html_url: 'https://example.org/base',
        },
        after_full_scan: { id: 'after', html_url: 'https://example.org/head' },
      },
    }
    const result = { ok: true, data } as const
    await outputDiffScan(result, jsonOptions)
    const standard = JSON.parse(String(vi.mocked(logger.log).mock.calls[0]![0]))
    expect(standard.data).toEqual(data)
    expect(standard.ok).toBe(true)
    expect(standard).toMatchObject({
      old_scan_id: 'before',
      new_scan_id: 'after',
      old_scan_url: 'https://example.org/base',
      new_scan_url: 'https://example.org/head',
      decision: 'fail',
      new_alerts: [{ key: 'alert-1' }],
    })
    expect(process.exitCode).toBe(1)
  })

  it('keeps both requested IDs and the API error in a JSON file', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'socket-diff-'))
    const file = path.join(temporaryDirectory, 'diff.json')
    const failure = { ok: false, code: 2, message: 'Scan unavailable' } as const
    fetchDiffScan.mockResolvedValueOnce(failure)
    await handleDiffScan({
      depth: 0,
      file,
      id1: 'base',
      id2: 'head',
      orgSlug: 'example',
      outputKind: 'json',
      strictBlocking: false,
    })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      ...failure,
      old_scan_id: 'base',
      new_scan_id: 'head',
      head_scan_id: null,
      old_scan_url: null,
      new_scan_url: null,
      comparison_status: 'incomplete',
      decision: 'unknown',
    })
    expect(process.exitCode).toBe(2)
  })

  it('writes a blocking comparison to the requested file', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'socket-diff-'))
    const file = path.join(temporaryDirectory, 'diff.json')
    await outputDiffScan({ ok: true, data: diff } as never, {
      ...jsonOptions,
      file,
    })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
      schema_version: '1',
      decision: 'fail',
      scan_failed: true,
    })
    expect(process.exitCode).toBe(1)
  })

  it('reports when the comparison destination is a directory', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'socket-diff-'))
    await outputDiffScan({ ok: true, data: diff } as never, {
      ...jsonOptions,
      strictBlocking: false,
      file: temporaryDirectory,
    })
    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining(temporaryDirectory),
    )
    expect(process.exitCode).toBe(1)
  })

  it('sends available findings when a comparison is incomplete', async () => {
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({ url: 'https://hooks.example.invalid/diff' }),
    )
    postSlack.mockReset().mockResolvedValue({ ok: true, status: 200 })
    await outputDiffScan(
      {
        ok: true,
        data: {
          diff_scan: {
            ...diff.diff_scan,
            incomplete: true,
            artifacts: {
              ...diff.diff_scan.artifacts,
              added: diff.diff_scan.artifacts.unchanged,
            },
          },
        },
      } as never,
      {
        ...jsonOptions,
        notificationContext: { repository: 'example' },
      },
    )
    expect(process.exitCode).toBe(3)
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('"comparison_status": "incomplete"'),
    )
    expect(JSON.stringify(postSlack.mock.calls[0]?.[1]?.body)).toContain(
      'left-pad',
    )
  })

  it('emits an incomplete comparison when the API fails', async () => {
    await outputDiffScan(
      { ok: false, code: 7, message: 'service unavailable' },
      jsonOptions,
    )
    expect(
      JSON.parse(String(vi.mocked(logger.log).mock.lastCall?.[0])),
    ).toMatchObject({
      decision: 'unknown',
      error: { message: 'service unavailable' },
    })
    expect(process.exitCode).toBe(7)
  })

  it('prints API failures as JSON while preserving the server exit code', async () => {
    await outputDiffScan(
      { ok: false, code: 7, message: 'scan diff unavailable' },
      { depth: 0, file: '', outputKind: 'json', strictBlocking: false },
    )

    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('scan diff unavailable'),
    )
    expect(process.exitCode).toBe(7)
  })

  it('prints API failures with the Socket badge in text mode', async () => {
    await outputDiffScan(
      { ok: false, message: 'scan diff unavailable', cause: 'try again' },
      { depth: 0, file: '', outputKind: 'text', strictBlocking: false },
    )

    expect(logger.fail).toHaveBeenCalledWith(
      expect.stringContaining('scan diff unavailable'),
    )
  })

  it('renders changed packages and scan metadata in Markdown mode', async () => {
    const markdownDiff = structuredClone(diff)
    markdownDiff.diff_scan.html_url = 'https://socket.dev/diff/123'
    markdownDiff.diff_scan.before_full_scan = {
      id: 'before',
      repository_slug: 'example/repo',
      organization_slug: 'example',
      pull_request: 0,
      organization_id: 'org-id',
      repository_id: 'repo-id',
    }
    markdownDiff.diff_scan.after_full_scan = {
      id: 'after',
      repository_slug: 'example/repo',
      organization_slug: 'example',
      pull_request: 42,
      organization_id: 'org-id',
      repository_id: 'repo-id',
    }
    markdownDiff.diff_scan.artifacts.added = [
      {
        type: 'npm',
        namespace: '/@one/',
        name: 'new-package',
        version: '1.2.3',
      },
    ]
    markdownDiff.diff_scan.artifacts.removed = [
      {
        type: 'npm',
        name: 'old-package',
        version: '1.0.0',
      },
    ]
    markdownDiff.diff_scan.artifacts.replaced = [
      {
        type: 'npm',
        name: 'replaced-package',
        version: '3.0.0',
      },
    ]
    markdownDiff.diff_scan.artifacts.updated = [
      {
        type: 'npm',
        name: 'updated-package',
        version: '2.0.0',
      },
    ]

    await outputDiffScan({ ok: true, data: markdownDiff } as never, {
      depth: 0,
      file: '',
      outputKind: 'markdown',
      strictBlocking: false,
    })

    const rendered = vi.mocked(logger.log).mock.calls.flat().join('\n')
    expect(rendered).toContain('- npm @one/new-package@1.2.3')
    expect(rendered).toContain('- npm old-package@1.0.0')
    expect(rendered).toContain('- npm replaced-package@3.0.0')
    expect(rendered).toContain('- npm updated-package@2.0.0')
    expect(logger.log).toHaveBeenCalledWith('- repo: example/repo')
    expect(logger.log).toHaveBeenCalledWith('- org: example')
    expect(rendered).toContain('https://socket.dev/diff/123')
  })

  it('limits each Markdown package category to ten entries and reports the remainder', async () => {
    const manyAdded = structuredClone(diff)
    manyAdded.diff_scan.artifacts.added = createManyArtifacts()
    manyAdded.diff_scan.artifacts.removed = createManyArtifacts()
    manyAdded.diff_scan.artifacts.replaced = createManyArtifacts()
    manyAdded.diff_scan.artifacts.updated = createManyArtifacts()
    manyAdded.diff_scan.artifacts.unchanged = createManyArtifacts()
    manyAdded.diff_scan.after_full_scan = { id: 'after', pull_request: 0 }

    await outputDiffScan({ ok: true, data: manyAdded } as never, {
      depth: 0,
      file: '',
      outputKind: 'markdown',
      strictBlocking: false,
    })

    const rendered = vi.mocked(logger.log).mock.calls.flat().join('\n')
    expect(rendered).toContain('- npm package-9@1.0.0')
    expect(rendered).not.toContain('- npm package-10@1.0.0')
    expect(rendered.match(/\.\.\. and 2 more/gu)).toHaveLength(5)
    expect(logger.log).not.toHaveBeenCalledWith('- pull_request: 0')
  })

  it('writes complete JSON reports to a file and reports successful completion', async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'socket-diff-output-'),
    )
    const filepath = path.join(temporaryDirectory, 'diff.json')

    await outputDiffScan({ ok: true, data: diff } as never, {
      depth: 0,
      file: filepath,
      outputKind: 'json',
      strictBlocking: false,
    })
    await vi.waitFor(() => expect(logger.success).toHaveBeenCalledOnce())

    const result = JSON.parse(await readFile(filepath, 'utf8'))
    expect(result.data.diff_scan.before_full_scan.id).toBe('before')
    expect(logger.log).not.toHaveBeenCalled()
  })

  it('reports file write errors instead of claiming the report was saved', async () => {
    temporaryDirectory = await mkdtemp(
      path.join(os.tmpdir(), 'socket-diff-output-error-'),
    )
    const filepath = path.join(temporaryDirectory, 'missing', 'diff.json')

    await outputDiffScan({ ok: true, data: diff } as never, {
      depth: 0,
      file: filepath,
      outputKind: 'json',
      strictBlocking: false,
    })
    await vi.waitFor(() =>
      expect(logger.fail).toHaveBeenCalledWith(
        `Writing to \`${filepath}\` failed...`,
      ),
    )

    expect(logger.success).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith(expect.any(Error))
  })

  it('prints inspected results with the requested depth in terminal mode', async () => {
    await outputDiffScan({ ok: true, data: diff } as never, {
      depth: 2,
      file: '',
      outputKind: 'text',
      strictBlocking: false,
    })

    expect(logger.log).toHaveBeenCalledWith('Diff scan result:')
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('use the --json flag'),
    )
  })
  it('sends an opted-in PR report with caller-provided repository and branch metadata', async () => {
    vi.stubEnv(
      'SOCKET_SLACK_CONFIG_JSON',
      JSON.stringify({ url: 'https://hooks.example.invalid/secret' }),
    )
    const post = postSlack
      .mockReset()
      .mockResolvedValue({ ok: true, status: 200 })

    fetchDiffScan.mockResolvedValue({
      ok: true,
      data: {
        diff_scan: {
          ...diff.diff_scan,
          id: 'diff-id',
          html_url: 'https://socket.dev/scan/diff',
          artifacts: {
            ...diff.diff_scan.artifacts,
            added: [
              {
                type: 'npm',
                name: 'left-pad',
                version: '1.0.0',
                alerts: [
                  {
                    action: 'error',
                    type: 'test-alert',
                    key: 'alert-1',
                    severity: 'high',
                  },
                ],
              },
            ],
            unchanged: [],
          },
        },
      },
    })

    await handlePrDiffScan({
      id1: 'before',
      id2: 'after',
      orgSlug: 'example',
      outputKind: 'json',
      notificationContext: {
        repository: 'socket-cli',
        branch: 'feature/security',
      },
    })

    expect(post).toHaveBeenCalledOnce()
    const body = JSON.stringify(post.mock.calls[0]?.[1]?.body)
    expect(body).toContain('socket-cli')
    expect(body).toContain('feature/security')
    expect(body).toContain('left-pad')
  })
})

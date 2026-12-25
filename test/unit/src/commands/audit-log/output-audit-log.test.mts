import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const nativeTable = vi.hoisted(() =>
  vi.fn<
    typeof import('../../../../../src/sea/opentui.mts')['showNativeTable']
  >(),
)
vi.mock('../../../../../src/sea/native-ui.mts', () => ({
  withNativeUi: (
    use: (ui: { showNativeTable: typeof nativeTable }) => unknown,
  ) => use({ showNativeTable: nativeTable }),
}))

const {
  boxes: boxesMock,
  require: requireMock,
  screen: screenMock,
  table: tableMock,
} = vi.hoisted(() => {
  const screen = {
    append: vi.fn(),
    destroy: vi.fn(),
    key: vi.fn(),
    render: vi.fn(),
  }
  const table = {
    focus: vi.fn(),
    rows: { on: vi.fn(), selected: 0 },
    setData: vi.fn(),
  }
  const boxes: Array<{
    initialContent: string
    setContent: ReturnType<typeof vi.fn>
  }> = []
  const screenConstructor = vi.fn(function ScreenWidget() {
    return screen
  })
  const tableConstructor = vi.fn(function TableWidget() {
    return table
  })
  const boxConstructor = vi.fn(function BoxWidget(options: {
    content: string
  }) {
    const widget = { initialContent: options.content, setContent: vi.fn() }
    boxes.push(widget)
    return widget
  })
  const require = vi.fn((specifier: string) => {
    if (specifier === 'blessed/lib/widgets/screen.js') {
      return screenConstructor
    }
    if (specifier === 'blessed-contrib/lib/widget/table.js') {
      return tableConstructor
    }
    return boxConstructor
  })
  return { boxes, require, screen, table }
})

vi.mock('node:module', async importOriginal => {
  const actual = await importOriginal<typeof import('node:module')>()
  return { ...actual, createRequire: () => requireMock }
})

import FIXTURE from '../../../../../src/commands/audit-log/audit-fixture.json' with {
  type: 'json',
}
import {
  outputAsJson,
  outputAsMarkdown,
  outputAuditLog,
} from '../../../../../src/commands/audit-log/output-audit-log.mts'
import {
  OUTPUT_JSON,
  OUTPUT_MARKDOWN,
  OUTPUT_TEXT,
} from '../../../../../src/constants.mts'
import { logger } from '../../../../../src/utils/logger.mts'

import type { SocketSdkSuccessResult } from '@socketsecurity/sdk'

type AuditLogs = SocketSdkSuccessResult<'getAuditLogEvents'>['data']['results']

describe('output-audit-log', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('reports API failures in JSON and preserves their process exit code', async () => {
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
    const fail = vi.spyOn(logger, 'fail').mockImplementation(() => undefined)
    const result = {
      ok: false as const,
      code: 7,
      message: 'Request failed',
      cause: 'Offline',
    }

    await outputAuditLog(result, {
      logType: 'login',
      orgSlug: 'socket',
      outputKind: OUTPUT_JSON,
      page: 2,
      perPage: 5,
    })

    expect(process.exitCode).toBe(7)
    expect(log.mock.calls[0]?.[0]).toContain('"ok": false')
    expect(fail).not.toHaveBeenCalled()
  })

  it('prints text failures without opening the audit log table', async () => {
    const fail = vi.spyOn(logger, 'fail').mockReturnValue(logger)

    await outputAuditLog(
      { ok: false, code: 7, message: 'Request failed', cause: 'Offline' },
      {
        logType: 'login',
        orgSlug: 'fixture-org',
        outputKind: OUTPUT_TEXT,
        page: 1,
        perPage: 10,
      },
    )

    expect(process.exitCode).toBe(7)
    expect(fail).toHaveBeenCalledWith(expect.stringContaining('Offline'))
    expect(screenMock.render).not.toHaveBeenCalled()
  })

  it('writes a Markdown success report and returns before opening the terminal view', async () => {
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
    const fail = vi.spyOn(logger, 'fail').mockImplementation(() => undefined)

    await outputAuditLog(
      { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) },
      {
        logType: 'updateApiTokenScopes',
        orgSlug: 'socket',
        outputKind: OUTPUT_MARKDOWN,
        page: 1,
        perPage: 10,
      },
    )

    expect(log.mock.calls[0]?.[0]).toContain('# Socket Audit Logs')
    expect(fail).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(originalExitCode)
    expect(screenMock.render).not.toHaveBeenCalled()
  })

  it('updates details for the selected table row and logs the final selection', async () => {
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)
    boxesMock.length = 0
    tableMock.rows.selected = 0

    await outputAuditLog(
      { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) },
      {
        logType: '',
        orgSlug: 'socket',
        outputKind: 'table' as never,
        page: 1,
        perPage: 10,
      },
    )

    expect(tableMock.setData).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.arrayContaining([' Event id']),
      }),
    )
    expect(tableMock.focus).toHaveBeenCalledOnce()
    expect(screenMock.append).toHaveBeenCalledTimes(3)
    expect(screenMock.render).toHaveBeenCalledOnce()
    expect(boxesMock[1]?.initialContent).toContain('"event_id": "123112"')

    const selectionHandler = tableMock.rows.on.mock.calls[0]?.[1] as
      | (() => void)
      | undefined
    tableMock.rows.selected = 1
    selectionHandler?.()
    expect(boxesMock[1]?.setContent).toHaveBeenLastCalledWith(
      expect.stringContaining('event_id: "122421"'),
    )

    const returnHandler = screenMock.key.mock.calls.find(
      ([keys]) => Array.isArray(keys) && keys.includes('return'),
    )?.[1] as (() => void) | undefined
    returnHandler?.()
    expect(screenMock.destroy).toHaveBeenCalledOnce()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('122421'))
  })

  describe('json', () => {
    it('should return formatted json string', async () => {
      const r = await outputAsJson(
        { ok: true, data: JSON.parse(JSON.stringify(FIXTURE)) },
        {
          logType: '',
          orgSlug: 'noorgslug',
          page: 1,
          perPage: 10,
        },
      )
      expect(r).toMatchInlineSnapshot(`
        "{
          "ok": true,
          "data": {
            "desc": "Audit logs for given query",
            "generated": "<redacted>",
            "logType": "",
            "nextPage": "2",
            "org": "noorgslug",
            "page": 1,
            "perPage": 10,
            "logs": [
              {
                "event_id": "123112",
                "created_at": "2025-04-02T01:47:26.914Z",
                "ip_address": "",
                "type": "updateOrganizationSetting",
                "user_agent": "",
                "user_email": "person@socket.dev"
              },
              {
                "event_id": "122421",
                "created_at": "2025-03-31T15:19:55.299Z",
                "ip_address": "123.123.321.213",
                "type": "createApiToken",
                "user_agent": "",
                "user_email": "person@socket.dev"
              },
              {
                "event_id": "121392",
                "created_at": "2025-03-27T16:24:36.344Z",
                "ip_address": "",
                "type": "updateOrganizationSetting",
                "user_agent": "super ai .com",
                "user_email": "person@socket.dev"
              },
              {
                "event_id": "121391",
                "created_at": "2025-03-27T16:24:33.912Z",
                "ip_address": "",
                "type": "updateOrganizationSetting",
                "user_agent": "",
                "user_email": "person@socket.dev"
              },
              {
                "event_id": "120287",
                "created_at": "2025-03-24T21:52:12.879Z",
                "ip_address": "",
                "type": "updateAlertTriage",
                "user_agent": "",
                "user_email": "person@socket.dev"
              },
              {
                "event_id": "118431",
                "created_at": "2025-03-17T15:57:29.885Z",
                "ip_address": "",
                "type": "updateOrganizationSetting",
                "user_agent": "",
                "user_email": "person@socket.dev"
              },
              {
                "event_id": "116928",
                "created_at": "2025-03-10T22:53:35.734Z",
                "ip_address": "",
                "type": "updateApiTokenScopes",
                "user_agent": "",
                "user_email": "person@socket.dev"
              }
            ]
          }
        }
        "
      `)
    })

    it('should return empty object string on error', async () => {
      const r = await outputAsJson({} as AuditLogs, {
        logType: '',
        orgSlug: 'noorgslug',
        page: 1,
        perPage: 10,
      })
      expect(r).toMatchInlineSnapshot(`
        "{}
        "
      `)
    })
  })

  describe('markdown', () => {
    it('should return markdown report', async () => {
      const r = await outputAsMarkdown(JSON.parse(JSON.stringify(FIXTURE)), {
        logType: '',
        orgSlug: 'noorgslug',
        page: 1,
        perPage: 10,
      })
      expect(r).toMatchInlineSnapshot(`
        "
        # Socket Audit Logs

        These are the Socket.dev audit logs as per requested query.
        - org: noorgslug
        - type filter: (none)
        - page: 1
        - next page: 2
        - per page: 10
        - generated: <redacted>

        | -------- | ------------------------ | ------------------------- | ----------------- | --------------- | ------------- |
        | event_id | created_at               | type                      | user_email        | ip_address      | user_agent    |
        | -------- | ------------------------ | ------------------------- | ----------------- | --------------- | ------------- |
        | 123112   | 2025-04-02T01:47:26.914Z | updateOrganizationSetting | person@socket.dev |                 |               |
        | 122421   | 2025-03-31T15:19:55.299Z | createApiToken            | person@socket.dev | 123.123.321.213 |               |
        | 121392   | 2025-03-27T16:24:36.344Z | updateOrganizationSetting | person@socket.dev |                 | super ai .com |
        | 121391   | 2025-03-27T16:24:33.912Z | updateOrganizationSetting | person@socket.dev |                 |               |
        | 120287   | 2025-03-24T21:52:12.879Z | updateAlertTriage         | person@socket.dev |                 |               |
        | 118431   | 2025-03-17T15:57:29.885Z | updateOrganizationSetting | person@socket.dev |                 |               |
        | 116928   | 2025-03-10T22:53:35.734Z | updateApiTokenScopes      | person@socket.dev |                 |               |
        | -------- | ------------------------ | ------------------------- | ----------------- | --------------- | ------------- |
        "
      `)
    })

    it('should return error report on error', async () => {
      const r = await outputAsMarkdown(
        {}, // this will fail
        {
          logType: '',
          orgSlug: 'noorgslug',
          page: 1,
          perPage: 10,
        },
      )
      expect(r).toMatchInlineSnapshot(
        `"Failed to generate the markdown report"`,
      )
    })
  })

  it.each(['', 'true'])(
    'prints JSON without opening the audit table (native=%s)',
    async native => {
      vi.stubEnv('SOCKET_SEA_BUILD', native)
      requireMock.mockClear()
      const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
      await outputAuditLog(
        { ok: true, data: structuredClone(FIXTURE) },
        {
          logType: '',
          orgSlug: 'socket',
          outputKind: 'json',
          page: 1,
          perPage: 10,
        },
      )
      expect(log).toHaveBeenCalledOnce()
      expect(JSON.parse(String(log.mock.calls[0]?.[0])).data).toMatchObject({
        org: 'socket',
        logs: expect.arrayContaining([
          expect.objectContaining({ event_id: '123112' }),
        ]),
      })
      expect(nativeTable).not.toHaveBeenCalled()
      expect(requireMock).not.toHaveBeenCalled()
    },
  )

  it('shows an empty details pane when there are no audit events', async () => {
    vi.stubEnv('SOCKET_SEA_BUILD', '')
    boxesMock.length = 0
    await outputAuditLog(
      { ok: true, data: { ...structuredClone(FIXTURE), results: [] } },
      {
        logType: '',
        orgSlug: 'fixture',
        outputKind: OUTPUT_TEXT,
        page: 1,
        perPage: 10,
      },
    )
    expect(boxesMock.some(box => box.initialContent === '(none)')).toBe(true)
  })

  it('shows audit event fields and payload in the native table', async () => {
    vi.stubEnv('SOCKET_SEA_BUILD', 'true')
    for (const stream of ['stdin', 'stdout'] as const) {
      vi.spyOn(process, stream, 'get').mockReturnValue(
        Object.create(process[stream], { isTTY: { value: true } }),
      )
    }
    const log = vi.spyOn(logger, 'log').mockImplementation(() => {})
    await outputAuditLog(
      { ok: true, data: structuredClone(FIXTURE) },
      {
        logType: '',
        orgSlug: 'socket',
        outputKind: 'text',
        page: 1,
        perPage: 10,
      },
    )
    const [title, rows, detailsAt] = nativeTable.mock.calls[0]!
    const exportDir = await mkdtemp(
      path.join(tmpdir(), 'socket-report-export-'),
    )
    const csv = path.join(exportDir, 'report.csv')
    try {
      const [, , detailAt, save, dateAt] = nativeTable.mock.calls[0]!
      expect(dateAt!(0)).toBe(FIXTURE.results[0]!.created_at)
      expect(dateAt!(50)).toBe('')
      await expect(save(csv)).resolves.toBe(csv)
      expect(await readFile(csv, 'utf8')).toContain('122421')
      expect(detailAt(50)).toBe('')
    } finally {
      await rm(exportDir, { recursive: true, force: true })
    }
    expect(title).toBe('Socket Audit Log')
    expect(detailsAt(1)).toContain('Organization: socket')
    expect(rows[1]).toContain('122421')
    expect(detailsAt(1)).toContain(' | ID: 122421\nCreated at:')
    expect(log).not.toHaveBeenCalled()
  })
})

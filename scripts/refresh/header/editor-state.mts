import { parseDesign } from './design.mts'

interface EditorStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const editorDesignKeys = {
  brushClear: 'socket-cli.header-editor.brush-clear.v1',
  brushHistory: 'socket-cli.header-editor.brush-history.v1',
  draft: 'socket-cli.header-editor.sliders.v1',
  fillSize: 'socket-cli.header-editor.fill-size.v1',
  particles: 'socket-cli.header-editor.particles.v1',
  preferences: 'socket-cli.header-editor.preferences.v1',
  resetHistory: 'socket-cli.header-editor.reset-history.v2',
  savedPath: 'socket-cli.header-editor.saved-path.v1',
} as const

interface ResetStorage {
  removeItem(key: string): void
  setItem(key: string, value: string): void
}

export function resetEditorDesign(
  preferences: Record<string, unknown>,
  local: () => ResetStorage,
  session: () => ResetStorage,
) {
  // Panel, theme and preview choices are separate from the design.
  for (const key of Object.keys(preferences)) {
    if (
      /^(?:gleam|original|particles|guide|outline|pausedFrame|brushMode|brushPart|brushSize|fillSize|show-gaps)(?:-|$)/u.test(
        key,
      )
    ) {
      delete preferences[key]
    }
  }
  try {
    const storage = local()
    for (const key of [
      editorDesignKeys.draft,
      editorDesignKeys.fillSize,
      editorDesignKeys.brushClear,
      editorDesignKeys.brushHistory,
      editorDesignKeys.resetHistory,
      editorDesignKeys.savedPath,
    ]) {
      storage.removeItem(key)
    }
    storage.setItem(editorDesignKeys.preferences, JSON.stringify(preferences))
  } catch {
    // A standalone designer can run with storage blocked.
  }
  try {
    const storage = session()
    for (const suffix of ['', '.shield', '.word']) {
      storage.removeItem(editorDesignKeys.particles + suffix)
    }
  } catch {
    // Older drafts may have saved particle choices separately.
  }
}

export function readEditorState(key: string, storage: () => EditorStorage) {
  try {
    const raw = storage().getItem(key)
    const value: unknown = raw === null ? undefined : JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>
    }
  } catch {
    // Storage is optional. A corrupt draft should not block the editor.
  }
  return undefined
}

export function writeEditorState(
  key: string,
  value: unknown,
  storage: () => EditorStorage,
) {
  try {
    storage().setItem(key, JSON.stringify(value))
  } catch {
    // Editing and downloading also work without storage.
  }
}

export function readPreviewChoice(
  preferences: Record<string, unknown>,
  key: string,
  fallback = false,
) {
  const choice = preferences[key]
  return typeof choice === 'boolean' ? choice : fallback
}

export const cancelWindowMs = 10_000

export function countdownSeconds(expiresAt: number, now: number) {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

// One timer for all pending actions of the same kind, including after reload.
export function createCountdown(
  actions: Map<string, { expiresAt: number }>,
  persist: () => void,
  refresh: () => void,
) {
  let timer: ReturnType<typeof setTimeout>
  return function tick() {
    clearTimeout(timer)
    const now = Date.now()
    const before = actions.size
    let next = Infinity
    for (const [part, pending] of actions) {
      const delay = pending.expiresAt - now
      if (delay <= 0) {
        actions.delete(part)
      } else {
        next = Math.min(next, delay % 1000 || 1000)
      }
    }
    if (actions.size !== before) {
      persist()
    }
    if (Number.isFinite(next)) {
      timer = setTimeout(tick, next)
    }
    refresh()
  }
}

export function readPendingAction(value: unknown, now = Date.now()) {
  if (!value || typeof value !== 'object' || !('expiresAt' in value)) {
    return undefined
  }
  const expiresAt = value.expiresAt
  if (
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= now
  ) {
    return undefined
  }
  return { ...value, expiresAt } as Record<string, unknown> & {
    expiresAt: number
  }
}

export function decodeResetHistory(value: unknown, now = Date.now()) {
  const previous = readPendingAction(value, now)
  if (!previous) {
    return undefined
  }
  try {
    return {
      design: parseDesign(JSON.stringify(previous['design'])),
      expiresAt: previous.expiresAt,
      history: previous['history'],
      ...(previous['effects'] && typeof previous['effects'] === 'object'
        ? { effects: previous['effects'] }
        : {}),
    }
  } catch {
    return undefined
  }
}

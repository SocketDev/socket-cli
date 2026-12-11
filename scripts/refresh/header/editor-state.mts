import { parseDesign } from './design.mts'

interface EditorStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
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
    }
  } catch {
    return undefined
  }
}

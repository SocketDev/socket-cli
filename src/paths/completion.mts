// Keep the original npm names for existing .bashrc registrations.
export function completionNames(native: boolean) {
  return native
    ? { provider: 'socket_sea_completion', file: 'socket-sea-completion.bash' }
    : { provider: 'socket_completion', file: 'socket-completion.bash' }
}

export const nativeCompletionRefreshArg = '--internal-refresh-bash-completion'

export type NativeCompletionMode = 'install' | 'upgrade' | 'refresh'

export function isNativeCompletionMode(
  value: unknown,
): value is NativeCompletionMode {
  return value === 'install' || value === 'upgrade' || value === 'refresh'
}

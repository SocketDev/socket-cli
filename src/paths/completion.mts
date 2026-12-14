// Keep the original npm names for existing .bashrc registrations.
export function completionNames(native: boolean) {
  return native
    ? { provider: 'socket_sea_completion', file: 'socket-sea-completion.bash' }
    : { provider: 'socket_completion', file: 'socket-completion.bash' }
}

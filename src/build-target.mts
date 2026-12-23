// Rolldown replaces this flag in both bundles. Use isSea() for Node SEA runtime APIs.
export function isSeaBuild(): boolean {
  return process.env['SOCKET_SEA_BUILD'] === 'true'
}

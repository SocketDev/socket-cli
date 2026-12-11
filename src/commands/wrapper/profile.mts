import { readFileSync, writeFileSync } from 'node:fs'

// Mark the aliases we own so turning them off preserves user-written aliases.
const nativeAliases = [
  'alias npm="socket npm --" # socket sfw',
  'alias npx="socket npx --" # socket sfw',
]
const firewallAliases = [
  'alias npm="sfw npm" # socket sfw',
  'alias npx="sfw npx" # socket sfw',
]
const ownedAliases = new Set([
  ...nativeAliases,
  ...firewallAliases,
  'alias npm="socket npm"',
  'alias npx="socket npx"',
])

export function setFirewallAliases(
  file: string,
  enabled: boolean,
  command: 'sfw' | 'socket' = 'sfw',
): void {
  const original = readFileSync(file, 'utf8')
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  let updated = original
    .split(/(?<=\n)/u)
    .filter(line => !ownedAliases.has(line.replace(/\r?\n$/u, '')))
    .join('')
  if (enabled) {
    if (updated && !updated.endsWith('\n')) {
      updated += newline
    }
    updated +=
      (command === 'socket' ? nativeAliases : firewallAliases).join(newline) +
      newline
  }
  if (updated !== original) {
    writeFileSync(file, updated)
  }
}

import { deprecatedSection } from './commands.mts'

import type { rootCommands } from '../../../commands.mts'

type HelpCommands = Partial<Record<keyof typeof rootCommands, string>>

// Show scanning and remediation first in root help.
const sharedCommands = {
  'Scan project': {
    scan: 'Run scans and view reports.',
    ci: 'Check dependencies in CI.',
  },
  'Fix vulns': {
    fix: 'Fix vulnerable dependencies.',
    patch: 'Apply certified patches.',
  },
  'Inspect packages': {
    package: 'Look up package scores.',
    deps: 'Find packages in your org.',
  },
  'Create SBOM': {
    manifest: 'Generate a Socket manifest.',
    cdxgen: 'Generate a CycloneDX SBOM.',
  },
  'Manage org': {
    repository: 'Manage repositories.',
    org: 'View org settings and policies.',
    license: 'View license policy.',
  },
  'View security activity': {
    analytics: 'View security trends.',
    'audit-log': 'View org activity.',
    'threat-feed': 'View new package threats (beta).',
  },
  'Customize CLI': {
    sfw: 'Set up Socket Firewall.',
    login: 'Sign in to Socket.',
    logout: 'Sign out of Socket.',
    config: 'Manage CLI settings.',
    install: 'Install tab completion.',
    uninstall: 'Remove tab completion.',
  },
} satisfies Record<string, HelpCommands>

const deprecatedCommands = {
  optimize: 'Set package overrides.',
} satisfies HelpCommands

export const rootHelpCatalog = {
  ...sharedCommands,
  'Socket Firewall': {
    bundle: 'Install gems from a Gemfile (Enterprise).',
    bundler: 'Manage gems for a Ruby app (Enterprise).',
    cargo: 'Fetch crates and build Rust projects.',
    gem: 'Install and update Ruby gems (Enterprise).',
    go: 'Fetch Go modules (Enterprise on Linux).',
    npm: 'Install Node.js packages.',
    npx: 'Run a tool from an npm package.',
    nuget: 'Restore .NET packages (Enterprise).',
    pip: 'Install Python packages.',
    pnpm: 'Install Node.js packages from a shared store.',
    uv: 'Set up a Python project or run a tool.',
    yarn: 'Sync packages with yarn.lock.',
  },
  [deprecatedSection]: deprecatedCommands,
}

export function helpCatalogForBuild(native: boolean) {
  return native ? rootHelpCatalog : sharedCommands
}

export function deprecatedHelpCommands(native: boolean) {
  return {
    ...(native
      ? {}
      : { npm: 'Use sfw npm.', npx: 'Use sfw npx.', ...deprecatedCommands }),
    wrapper: 'Use socket sfw on or off.',
    'raw-npm': 'Run npm without Socket checks.',
    'raw-npx': 'Run npx without Socket checks.',
  } satisfies HelpCommands
}

import type { rootCommands } from '../../../commands.mts'

type HelpCommands = Partial<Record<keyof typeof rootCommands, string>>

// Show scanning and remediation first in root help.
export const rootHelpCatalog = {
  'Scan project': {
    ci: 'Check dependencies in CI. Fail on blocking alerts.',
    scan: 'Create scans and view their reports.',
  },
  'Fix vulns': {
    fix: 'Find upgrades that fix known vulnerabilities.',
    patch: 'Apply or roll back Socket security patches.',
  },
  'Optimize deps': {
    optimize: 'Apply Socket Registry overrides.',
  },
  'Inspect packages': {
    package: 'Look up a package and its Socket score.',
    dependencies: 'Find packages used by your organization.',
  },
  'Create SBOM': {
    manifest: 'Generate a dependency manifest.',
    cdxgen: 'Generate a CycloneDX SBOM.',
  },
  'Manage org': {
    organization: 'View organization settings and policies.',
    repository: 'Manage registered repositories.',
    license: 'View your license policy.',
  },
  'View security activity': {
    'threat-feed': 'View newly reported package threats (beta).',
    analytics: 'View security trends.',
    'audit-log': 'View activity in your organization.',
  },
  'Customize CLI': {
    sfw: 'Set up Socket Firewall for npm and npx.',
    login: 'Sign in to Socket.',
    logout: 'Sign out of Socket.',
    config: 'View or change CLI settings.',
    install: 'Install shell tab completion.',
    uninstall: 'Remove shell tab completion.',
  },
} satisfies Record<string, HelpCommands>

export const deprecatedHelpCommands = {
  npm: 'Use sfw npm.',
  npx: 'Use sfw npx.',
  wrapper: 'Use socket sfw on or off.',
  'raw-npm': 'Run npm without Socket checks.',
  'raw-npx': 'Run npx without Socket checks.',
} satisfies HelpCommands

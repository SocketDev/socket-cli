// The CLI supplies Git and file defaults. The preview supplies sample answers.
export type SetupCommand = 'create' | 'github'
export type SetupField =
  | 'repo'
  | 'workspace'
  | 'branch'
  | 'autoManifest'
  | 'report'
  | 'all'
  | 'repos'
  | 'githubApiUrl'
  | 'orgGithub'
export type SetupKey = 'command' | SetupField | 'review'
export type SetupAnswers = Partial<Record<SetupField, string>>
type Toggle = 'all' | 'autoManifest' | 'report'
export type SetupConfig = Partial<
  Record<Toggle, boolean | undefined> &
    Record<Exclude<SetupField, Toggle>, string | undefined>
>

export const setupIntro = [
  'Note: This tool will set up flag and argument defaults for certain',
  '      CLI commands. You can still override them by explicitly',
  '      setting the flag. It is meant to be a convenience tool.',
  '',
  'This command will generate a `socket.json` file in the target cwd.',
  'You can choose to add this file to your repo (handy for collab)',
  'or to add it to the ignored files, or neither. This file is only',
  'used in CLI workflows.',
  '',
  'Note: For details on a flag you can run `socket <cmd> --help`',
]

export const setupAction = 'Begin'
export const setupTitle = 'Scan setup'

export type SetupStep = {
  key: SetupKey
  question: string
  npm: string
  hint?: string
  choices?: ReadonlyArray<{
    label: string
    value?: string
    description: string
  }>
}

export function setupToggle(no: string, yes: string) {
  return [
    { label: 'no', description: no },
    { label: 'yes', description: yes },
    {
      label: '(leave default)',
      value: '',
      description: 'Do not store a setting for this',
    },
  ]
}
export const setupCommand = {
  key: 'command',
  question: 'Which command do you want to set up?',
  npm: 'Which scan command do you want to configure?',
  choices: [
    {
      label: 'socket scan create',
      value: 'create',
      description: 'Scan a local project.',
    },
    {
      label: 'socket scan github',
      value: 'github',
      description: 'Scan repos from GitHub.',
    },
    {
      label: '(cancel)',
      value: '',
      description: 'Exit configurator, make no changes',
    },
  ],
} as const satisfies SetupStep

export const setupSteps: SetupStep[] = [
  setupCommand,
  {
    key: 'repo',
    question: 'Repo name?',
    npm: '(--repo) What repo name (slug) should be reported to Socket for this dir?',
    hint: 'Use the name you want to see in Socket.',
  },
  {
    key: 'workspace',
    question: 'Workspace?',
    npm: '(--workspace) The workspace in the Socket Organization that the repository is in to associate with the full scan.',
    hint: 'Use the workspace that owns this repo.',
  },
  {
    key: 'branch',
    question: 'Branch?',
    npm: '(--branch) What branch name (slug) should be reported to Socket for this dir?',
    hint: 'Use the branch you want to see in Socket.',
  },
  {
    key: 'autoManifest',
    question: 'Build a manifest before each scan?',
    choices: setupToggle(
      'Do not generate local manifest files',
      'Run `socket manifest auto` before the scan.',
    ),
    npm: '(--auto-manifest) Do you want to run `socket manifest auto` before creating a scan? You would need this for sbt, gradle, etc.',
    hint: 'Choose `yes` for Gradle or sbt. This runs `socket manifest auto`.',
  },
  {
    key: 'report',
    question: 'Wait for the scan and show its report?',
    choices: setupToggle(
      'Do not wait for Scan result and report by default',
      'Wait for the scan and show its report.',
    ),
    npm: '(--report) Do you want to enable --report by default?',
  },
  {
    key: 'all',
    question: 'Scan all GitHub repos by default?',
    choices: setupToggle(
      'Fetch repos if not given and ask which repo to run on',
      'Run on all remote repos by default',
    ),
    npm: '(--all) Do you by default want to fetch all repos from the GitHub API and scan all known repos?',
    hint: 'Choose `no` to pick which repos to scan.',
  },
  {
    key: 'repos',
    question: 'Which GitHub repos should we scan?',
    npm: '(--repos) Please enter the default repos to run this on, leave empty (backspace) to fetch from GitHub and ask interactive',
    hint: 'Leave blank to pick repos each time.',
  },
  {
    key: 'githubApiUrl',
    question: 'GitHub API URL?',
    npm: '(--github-api-url) Do you want to override the default github url?',
    hint: 'Change this only if you use a custom GitHub server.',
  },
  {
    key: 'orgGithub',
    question: 'GitHub org?',
    npm: '(--org-github) Do you want to change the org slug that is used when talking to the GitHub API? Defaults to your Socket org slug.',
    hint: 'Leave blank to use your Socket org name.',
  },
  {
    key: 'review',
    question: 'Save these defaults in socket.json?',
    npm: 'Do you want to write the new config to {path} ?',
    choices: [
      { label: 'yes', description: 'Update config' },
      { label: 'no', description: 'Do not update the config' },
    ],
  },
]

export function setupStep(key: SetupKey) {
  return setupSteps.find(step => step.key === key)!
}

export function setupFields(command: SetupCommand, all: boolean): SetupField[] {
  if (command === 'create') {
    return ['repo', 'workspace', 'branch', 'autoManifest', 'report']
  }
  return all
    ? ['all', 'githubApiUrl', 'orgGithub']
    : ['all', 'repos', 'githubApiUrl', 'orgGithub']
}

export function setupAnswer(value: boolean | string | undefined) {
  return value === true ? 'yes' : value === false ? 'no' : (value ?? '')
}

// Only change fields the user saw. Keep a saved repo list when --all skips it.
export function scanDefaults(
  command: SetupCommand,
  answers: SetupAnswers,
  githubApiUrl: string | undefined,
  previous: SetupConfig = {},
) {
  const config = { ...previous }
  for (const key of setupFields(command, answers.all === 'yes')) {
    const value = answers[key]?.trim()
    if (value === undefined) {
      continue
    }
    if (!value || (key === 'githubApiUrl' && value === githubApiUrl)) {
      delete config[key]
    } else {
      if (key === 'all' || key === 'autoManifest' || key === 'report') {
        config[key] = value === 'yes'
      } else {
        config[key] = value
      }
    }
  }
  return config
}

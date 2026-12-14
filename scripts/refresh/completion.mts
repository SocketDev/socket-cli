import { bash } from '@optique/core/completion'

import { completionNames } from '../../src/paths/completion.mts'
import details from '../../src/utils/terminal/help/details.json' with {
  type: 'json',
}

// The help browser lists flags for top-level commands only.
const nestedFlags: Record<string, string> = {
  'config auto': '--json --markdown',
  'config get': '--json --markdown',
  'config list': '--full --json --markdown',
  'config set': '--json --markdown',
  'config unset': '--json --markdown',
  'manifest auto': '--cwd --verbose',
  'manifest conda': '--file --stdin --out --stdout --verbose',
  'manifest gradle': '--bin --gradle-opts --verbose',
  'manifest kotlin': '--bin --gradle-opts --verbose',
  'manifest scala': '--bin --out --sbt-opts --stdout --verbose',
  'manifest setup': '--cwd --default-on-read-error',
  'package score': '--json --markdown',
  'package shallow': '--json --markdown',
  'repository create':
    '--default-branch --homepage --interactive --org --repo-description --repo-name --visibility',
  'repository del': '--interactive --org',
  'repository list':
    '--all --direction --interactive --json --markdown --org --page --per-page --sort',
  'repository update':
    '--default-branch --homepage --interactive --org --repo-description --repo-name --visibility',
  'repository view': '--interactive --org --repo-name',
  'scan create':
    '--auto-manifest --branch --commit-hash --commit-message --committers --cwd --default-branch --exclude-paths --excluded-ecosystems --include-dirs --include-module-folders --interactive --json --markdown --org --pull-request --reach --reach-analysis-memory-limit --reach-analysis-timeout --reach-disable-analytics --reach-ecosystems --reach-min-severity --read-only --repo --report --set-as-alerts-page --sub-path --tmp --workspace-name --uv-members --bazel',
  'scan del': '--interactive --org',
  'scan diff': '--depth --file --interactive --org',
  'scan list':
    '--branch --direction --from-time --interactive --json --markdown --org --page --per-page --repo --sort --until-time',
  'scan metadata': '--interactive --org',
  'scan reach':
    '--cwd --output --exclude-paths --reach-analysis-memory-limit --reach-analysis-timeout --reach-disable-analytics --reach-ecosystems --reach-min-severity',
  'scan report': '--fold --interactive --license --org --report-level --short',
  'scan setup': '--default-on-read-error --from-python',
  'scan view': '--interactive --org --stream',
}

type Registry = {
  rootCommands: Record<string, unknown>
  rootAliases: Record<string, { argv: string[] }>
}

function words(values: string[]) {
  // Only fixed command names and flags go into shell source.
  const suggestions = [...new Set(values)].sort().map(text => {
    if (!/^[a-zA-Z0-9_-]+$/.test(text)) {
      throw new Error(`Invalid completion word: ${text}`)
    }
    return { kind: 'literal' as const, text }
  })
  return [...bash.encodeSuggestions(suggestions)].join('').replaceAll('\n', ' ')
}

// The same file suggestions as Optique's path() value parser. Leave the
// pattern empty so Bash reads the live prefix and lists files on each Tab.
function pathSuggestion(
  type: 'directory' | 'file' | 'any',
  prefix = '',
  extensions?: string[],
) {
  const suggestion = {
    kind: 'file' as const,
    type,
    prefix,
    pattern: prefix,
    ...(extensions ? { extensions } : {}),
  }
  return [...bash.encodeSuggestions([suggestion])].join('')
}

const pathOptions = {
  '--cwd': (prefix: string) => pathSuggestion('directory', prefix),
  '--from-python': (prefix: string) =>
    pathSuggestion('file', prefix, ['toml', 'json']),
  '--file': (prefix: string) => pathSuggestion('file', prefix),
  '--out': (prefix: string) => pathSuggestion('file', prefix),
  '--output': (prefix: string) => pathSuggestion('file', prefix),
}

export async function generateBashCompletion(native: boolean) {
  // Import the registry only in the build, outside the CLI's startup path.
  const registry = new URL('../../src/commands.mts', import.meta.url)
  const { rootAliases, rootCommands }: Registry = await import(registry.href)
  const roots = [...Object.keys(rootCommands), ...Object.keys(rootAliases)]
  if (native) {
    const { additionalFirewallTools, unsupportedWrappers } = await import(
      '../../src/sea/firewall-tools.mts'
    )
    roots.push(
      ...additionalFirewallTools.filter(tool => !unsupportedWrappers.has(tool)),
    )
  }

  const common = [
    '--config',
    '--dry-run',
    '--help',
    '--version',
    '--no-spinner',
    ...(native
      ? ['--header', '--no-header', '--help-text', '--no-interactive', '-n']
      : ['--compact-header', '--no-banner', '--help-full']),
  ]
  const commands: Record<string, string[]> = {
    scan: ['github', 'meta', 'reachability'],
    manifest: ['yolo'],
    package: ['deep'],
    org: ['dependencies', 'license', 'security', 'quota'],
    'org policy': ['license', 'security'],
    sfw: ['on', 'off'],
    wrapper: ['on', 'off'],
  }
  const flags: Record<string, string[]> = {}
  for (const [name, rows] of Object.entries(details)) {
    for (const label of Object.keys(rows)) {
      if (/^[a-z][a-z0-9-]*$/.test(label)) {
        ;(commands[name] ??= []).push(label)
      } else {
        const option = /(?:^|, )(--[a-z0-9-]+)/.exec(label)?.[1]
        if (option && option !== '--header' && !common.includes(option)) {
          ;(flags[name] ??= []).push(option)
        }
      }
    }
  }
  for (const [name, options] of Object.entries(nestedFlags)) {
    flags[name] = options.split(' ')
  }
  flags['org deps'] = flags['deps'] ?? []
  flags['security'] = flags['license'] ?? []
  for (const policy of ['license', 'security']) {
    flags['org policy ' + policy] = flags[policy]!
  }
  flags['manifest cdxgen'] = flags['cdxgen'] ?? []
  const subcommands = Object.entries(commands)
    .flatMap(([parent, names]) =>
      names.map(name => `'${parent} ${words([name])}'`),
    )
    .join('|')
  const cases = (items: Record<string, string[]>) =>
    Object.entries(items)
      .map(
        ([name, values]) => `        '${name}') choices='${words(values)}' ;;`,
      )
      .join('\n')
  const aliases = Object.entries(rootAliases)
    .map(
      ([name, { argv }]) =>
        `            ${words([name])}) word=${words([argv[0]!])} ;;`,
    )
    .join('\n')

  const paths = Object.entries(pathOptions)
    .map(
      ([option, suggest]) =>
        `        ${option}) echo '${suggest('')}'; return ;;
        ${option}=*) echo '${suggest(option + '=')}'; return ;;`,
    )
    .join('\n')

  // Socket registers the generated function per installed name in .bashrc.
  // Keep Optique's function and omit its registration for the provider.
  const { provider } = completionNames(native)
  const script = bash.generateScript(provider)
  const end = script.lastIndexOf('\n}\n')
  if (end < 0 || !script.startsWith(`\nfunction _${provider} () {`)) {
    throw new Error('Unexpected Optique Bash completion format')
  }
  return `#!/usr/bin/env bash
_${provider}_version() { echo "%SOCKET_VERSION_TOKEN%"; }

# Optique calls this local provider instead of launching Socket on each Tab.
${provider}() {
    local cur="\${!#}" cmd='' word choices='' prefix='' IFS=' '
    local option=''
    while (( $# > 1 )); do
        word=$1
        shift
        case "$word" in
            --) return 0 ;;
            --config|-c|--org|--header|--repo|--branch|--id|${Object.keys(pathOptions).join('|')})
                if [[ $1 == -* ]]; then continue; fi
                if (( $# == 1 )); then
                    option=$word
                    break
                fi
                shift
                continue ;;
            -*) continue ;;
        esac
        if [[ -z $cmd ]]; then
            case "$word" in
${aliases}
            esac
            cmd=$word
        else
            # Only registered subcommands extend the path. Other words may
            # be option values or positional arguments.
            case "$cmd $word" in
                'org dependencies') cmd='org deps' ;;
                'org license'|'org security') cmd="org policy $word" ;;
                'scan meta') cmd='scan metadata' ;;
                'scan reachability') cmd='scan reach' ;;
                'manifest yolo') cmd='manifest auto' ;;
                'package deep') cmd='package score' ;;
                ${subcommands}) cmd="$cmd $word" ;;
            esac
        fi
    done
    case "$option" in
        --config|-c|--org|--repo|--branch|--id) return 0 ;;
    esac
    if [[ -z $option && $cur == --*=* ]]; then option=$cur; fi
    case "$option" in
${paths}
    esac
    if [[ ${native} == true && ( $option == --header || $cur == --header=* ) ]]; then
        choices='full compact none no'
        [[ $cur == --header=* ]] && prefix='--header='
    elif [[ $cur == -* ]]; then
        case "$cmd" in
${cases(flags)}
        esac
        choices="${words(common)} $choices"
    else
        case "$cmd" in
        'scan create'|'scan reach') echo '${pathSuggestion('any')}'; return ;;
        '') choices='${words(roots)}' ;;
${cases(commands)}
        esac
    fi
    for word in $choices; do
        if [[ $prefix$word == "$cur"* ]]; then
            printf '%s\\n' "$prefix$word"
        fi
    done
    return 0
}
${script.slice(0, end + 2)}
`
}

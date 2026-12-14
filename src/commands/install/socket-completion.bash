#!/usr/bin/env bash

# Declare associative arrays
declare -A COMMANDS
declare -A FLAGS

# Define command structure with nested subcommands
COMMANDS=(
    [analytics]=""
    [audit-log]=""
    [cdxgen]=""
    [ci]=""
    [config]="auto get list set unset"
    [config auto]=""
    [config get]=""
    [config list]=""
    [config set]=""
    [config unset]=""
    [deps]=""
    [diff-scan]="get"
    [diff-scan get]=""
    [fix]=""
    [install]="completion"
    [install completion]=""
    [login]=""
    [logout]=""
    [manifest]="auto cdxgen conda scala gradle kotlin"
    [manifest auto]=""
    [manifest conda]=""
    [manifest cdxgen]=""
    [manifest gradle]=""
    [manifest kotlin]=""
    [manifest scala]=""
    [manifest setup]=""
    [npm]=""
    [npx]=""
    [oops]=""
    [optimize]=""
    [org]="deps list quota policy"
    [org deps]=""
    [org list]=""
    [org policy]="license security"
    [org policy license]=""
    [org policy security]=""
    [org quota]=""
    [package]="score shallow"
    [package score]=""
    [package shallow]=""
    [raw-npm]=""
    [raw-npx]=""
    [report]="create view"
    [report create]=""
    [report view]=""
    [repos]="create view list del update"
    [repos create]=""
    [repos del]=""
    [repos list]=""
    [repos update]=""
    [repos view]=""
    [scan]="create list del diff metadata report setup view"
    [scan create]=""
    [scan del]=""
    [scan diff]=""
    [scan list]=""
    [scan metadata]=""
    [scan reach]=""
    [scan report]=""
    [scan setup]=""
    [scan view]=""
    [threat-feed]=""
    [uninstall]="completion"
    [uninstall completion]=""
    [sfw]="on off"
    [wrapper]="on off"
)

# Define flags
FLAGS=(
    [common]="--config --dry-run --help --version"
    [analytics]="--file --json --markdown --repo --scope --time"
    [audit-log]="--interactive --json --markdown --org --page --per-page --type"
    [cdxgen]="--api-key --author --auto-compositions --deep --evidence --exclude --exclude-type --fail-on-error --filter --generate-key-and-sign --include-crypto --include-formulation --install-deps --json-pretty --min-confidence --no-babel --only --output --parent-project-id --print --profile --project-group --project-name --project-id --project-version --recurse --required-only --resolve-class --server --server-host --server-port --server-url --skip-dt-tls-check --spec-version --standard --technique --type --validate"
    [ci]="--auto-manifest --excluded-ecosystems --include-dirs --include-module-folders --sub-path --workspace-name"
    [config]=""
    [config auto]="--json --markdown"
    [config get]="--json --markdown"
    [config list]="--full --json --markdown"
    [config set]="--json --markdown"
    [config unset]="--json --markdown"
    [deps]="--json --limit --markdown --offset --purls"
    [diff-scan]=""
    [diff-scan get]="--after --before --depth --file --json"
    [fix]="--auto-merge --id --limit --range-style"
    [install]=""
    [install completion]=""
    [login]="--api-base-url --api-proxy"
    [logout]=""
    [manifest]=""
    [manifest auto]="--cwd --verbose"
    [manifest conda]="--file --stdin --out --stdout --verbose"
    [manifest cdxgen]="--api-key --author --auto-compositions --deep --evidence --exclude --exclude-type --fail-on-error --filter --generate-key-and-sign --include-crypto --include-formulation --install-deps --json-pretty --min-confidence --no-babel --only --output --parent-project-id --print --profile --project-group --project-name --project-id --project-version --recurse --required-only --resolve-class --server --server-host --server-port --server-url --skip-dt-tls-check --spec-version --standard --technique --type --validate"
    [manifest gradle]="--bin --gradle-opts --verbose"
    [manifest kotlin]="--bin --gradle-opts --verbose"
    [manifest scala]="--bin --out --sbt-opts --stdout --verbose"
    [manifest setup]="--cwd --default-on-read-error"
    [npm]=""
    [npx]=""
    [oops]=""
    [optimize]="--json --markdown --pin --prod"
    [org]=""
    [org list]=""
    [org policy]=""
    [org policy license]="--interactive --org"
    [org policy security]="--interactive --org"
    [org quota]=""
    [package]=""
    [package score]="--json --markdown"
    [package shallow]="--json --markdown"
    [raw-npm]=""
    [raw-npx]=""
    [report]=""
    [report create]=""
    [report view]=""
    [repos]=""
    [repos create]="--default-branch --homepage --interactive --org --repo-description --repo-name --visibility"
    [repos del]="--interactive --org"
    [repos list]="--all --direction --interactive --json --markdown --org --page --per-page --sort"
    [repos update]="--default-branch --homepage --interactive --org --repo-description --repo-name --visibility"
    [repos view]="--interactive --org --repo-name"
    [scan]=""
    [scan create]="--auto-manifest --branch --commit-hash --commit-message --committers --cwd --default-branch --exclude-paths --excluded-ecosystems --include-dirs --include-module-folders --interactive --json --markdown --org --pull-request --reach --reach-analysis-memory-limit --reach-analysis-timeout --reach-disable-analytics --reach-ecosystems --reach-min-severity --read-only --repo --report --set-as-alerts-page --sub-path --tmp --workspace-name"
    [scan del]="--interactive --org"
    [scan diff]="--depth --file --interactive --org"
    [scan list]="--branch --direction --from-time --interactive --json --markdown --org --page --per-page --repo --sort --until-time"
    [scan metadata]="--interactive --org"
    [scan reach]="--exclude-paths --reach-analysis-memory-limit --reach-analysis-timeout --reach-disable-analytics --reach-ecosystems --reach-min-severity"
    [scan report]="--fold --interactive --license --org --report-level --short"
    [scan setup]="--default-on-read-error --from-python"
    [scan view]="--interactive --org --stream"
    [threat-feed]="--direction --eco --filter --interactive --json --markdown --org --page --per-page"
    [uninstall]=""
    [uninstall completion]=""
    [sfw]=""
    [wrapper]=""
)

FLAGS["org deps"]="${FLAGS[deps]}"

_socket_completion_version() {
  echo "%SOCKET_VERSION_TOKEN%" # replaced when installing
}

_socket_completion() {
    local cur prev words cword
    _init_completion || return

    # Accept long spellings while suggesting the short command names.
    case "${words[1]}" in
        dependencies) words[1]=deps ;;
        org|orgs|organization|organizations|organisation|organisations)
            words[1]=org
            if [[ "${words[2]:-}" == dependencies ]]; then
                words[2]=deps
            fi
            ;;
    esac

    # If we're at the start of a flag, show appropriate flags
    if [[ "$cur" == -* ]]; then
        # Get unique top-level commands
        local top_commands=""
        for cmd in "${!COMMANDS[@]}"; do
            # Get first word of the command
            local first_word=${cmd%% *}
            # Only add if not already in top_commands
            if [[ ! $top_commands =~ (^|[[:space:]])$first_word($|[[:space:]]) ]]; then
                top_commands="$top_commands $first_word"
            fi
        done

        # If we're at the first word, show common flags
        if [ "$cword" -eq 1 ]; then
            COMPREPLY=( $(compgen -W "${FLAGS[common]}" -- "$cur") )
            return 0
        fi

        # Build the command path up to the current word
        local cmd_path=""
        for ((i=1; i<cword; i++)); do
            if [ -z "$cmd_path" ]; then
                cmd_path="${words[$i]}"
            else
                cmd_path="$cmd_path ${words[$i]}"
            fi
        done

        local flags="${FLAGS[common]} ${FLAGS[$cmd_path]}"
        COMPREPLY=( $(compgen -W "$flags" -- "$cur") )
        return 0
    fi

    # Get unique top-level commands
    local top_commands=""
    for cmd in "${!COMMANDS[@]}"; do
        # Get first word of the command
        local first_word=${cmd%% *}
        # Only add if not already in top_commands
        if [[ ! $top_commands =~ (^|[[:space:]])$first_word($|[[:space:]]) ]]; then
            top_commands="$top_commands $first_word"
        fi
    done

    # If we're at the first word, show top-level commands
    if [ "$cword" -eq 1 ]; then
        COMPREPLY=( $(compgen -W "$top_commands dependencies organization organizations organisation organisations orgs" -- "$cur") )
        return 0
    fi

    # Build the command path up to the current word
    local cmd_path=""
    for ((i=1; i<cword; i++)); do
        if [ -z "$cmd_path" ]; then
            cmd_path="${words[$i]}"
        else
            cmd_path="$cmd_path ${words[$i]}"
        fi
    done

    # Check for subcommands at the current level
    local subcmds="${COMMANDS[$cmd_path]:-}"
    if [ -n "$subcmds" ]; then
        COMPREPLY=( $(compgen -W "$subcmds" -- "$cur") )
        return 0
    fi

    # We did not find any deeper subcommands so show flags
    local flags="${FLAGS[common]} ${FLAGS[$cmd_path]}"
    COMPREPLY=( $(compgen -W "$flags" -- "$cur") )
    return 0
}

# Register the completion function
# This script defines the `_socket_completion` function which provides tab
# completion for the Socket CLI. To use this completion:
#
# 1. Source this script in your current shell:
#    source /path/to/socket-completion.bash
#
# 2. Add the following to your ~/.bashrc to enable completion in new shells:
#    if [ -f /path/to/socket-completion.bash ]; then
#        source /path/to/socket-completion.bash
#        complete -F _socket_completion socket
#        complete -F _socket_completion ./sd
#        etc, must repeat for any alias you want it
#    fi

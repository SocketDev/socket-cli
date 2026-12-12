# Python CLI workflow map

Find the `socket` command for your `socketcli` job. Replace `BASE`, `HEAD`,
and `SCAN` with full scan IDs. Run the command with `--help` to see its flags.

Source: [Socket Python CLI](https://github.com/SocketDev/socket-python-cli/tree/main) · [Socket CLI](https://github.com/SocketDev/socket-cli/tree/v1.x)

## Compare scans and block builds

| Job | Socket CLI | Behavior |
| --- | --- | --- |
| Scan a branch or compare a PR | `socket ci` | Start with the PR’s base commit. The CLI checks up to 100 commits along the first-parent path for the nearest scan. |
| Compare two scans | `socket scan diff BASE HEAD --json` or `--markdown` | Show what changed between the scans. [Scan diff](../../commands/scan-diff.md) |
| Skip source-only changes | `socket ci` | Skip the scan when none of its input files changed. A skipped scan has no verdict. |
| Block on unchanged alerts too | `socket ci --strict-blocking` | Exit codes: 0 (pass or warn), 1 (block), 2 (bad input), 3 (system error), 130 (interrupt). `--exit-code-on-api-error` sets the API error code. [Exit-code tests](../../../test/unit/src/utils/ci-exit-code.test.mts) |

## Choose what to scan

| Job | Socket CLI | Behavior |
| --- | --- | --- |
| Select manifests | `socket scan create .` | Finds package files, including Python manifests. Use `--uv-members packages/api` for a uv member or `--exclude-paths 'vendor/**'` to skip a path. [uv tests](../../../test/unit/src/commands/scan/generate-uv-member-sboms.test.mts) |
| Choose files to send | `socket scan create` or `socket ci` | Use `--excluded-ecosystems pypi`, `--include-dirs coverage`, or `--include-module-folders`. Files on your ignore list stay out. |
| Scan a named workspace | `socket ci --workspace-name web --sub-path apps/web` | The same flags work on `scan create`. Paths in the same workspace share one scan and one base scan. |
| Set a reachability threshold | `socket scan create --reach --reach-min-severity high` | Show findings at or above the level you set. Your scan policy decides what blocks the build. The flag also works on `socket scan reach`. |

## Pull requests and merge requests

| Job | Socket CLI | What it does |
| --- | --- | --- |
| Post GitHub PR comments | `socket ci` | Socket builds the comments. To post or edit them, give the GitHub token write access to PRs. |
| Publish GitLab MR notes or commit status | `socket ci` | Turn on notes or status as needed. Let one tool post notes. To require a passing pipeline, also turn on the merge check with a Maintainer token. [CI settings](../../commands/ci.md) |
| Scan an Azure PR | `socket ci` in the validation build | Links the PR to its scan. If there is no base scan, the CLI can still run a full scan. |
| Apply ignore comments | `socket ci` | Checks GitHub write access or GitLab membership before it acts. Use `--disable-ignore` to opt out. |
| Scan in Buildkite or Bitbucket | `socket scan create --report` | Use the Socket API and compare known scan IDs with `socket scan diff BASE HEAD`. On GitHub, GitLab, and Azure, the CLI finds the PR for you. [Python CI examples][python-ref] |

## Save scan reports and files

| Output | Socket CLI | Source |
| --- | --- | --- |
| Python-compatible JSON and companion files | `socket scan diff BASE HEAD --json-format python-v1 --save-report` | Save the diff, summary, report link, and head scan SBOM. If the diff is incomplete, the result is unknown. |
| Submitted file list or archive | `socket scan create --save-submitted-files-list files.json --save-manifest-tar files.tar.gz` | After Socket creates the scan, save a list or a copy of the files you sent. |
| GitLab dependency report | `socket scan report SCAN --enable-gitlab-security` | Builds the GitLab report on your machine from Socket packages and alerts. |
| SARIF | `socket scan diff BASE HEAD --sarif --file results.sarif` | Uses the Socket diff. To read local reachability data, use `socket scan reach-sarif .socket.facts.json --file full.sarif`. |

## Legal and compliance exports

| Output | Socket CLI | Source |
| --- | --- | --- |
| Socket legal bundle | `socket scan diff BASE HEAD --legal` | Diff, head-scan SBOM, and license attribution. |
| FOSSA files | `socket scan diff BASE HEAD --legal-format fossa` | Saves analysis, test, link, and attribution files from Socket data. |

## Send alerts to Slack or Jira

| Job | Settings for `socket scan create --report` | Delivery |
| --- | --- | --- |
| Send a Slack summary | `SOCKET_SLACK_CONFIG_JSON`. Add `--reach` for reachability | Incoming webhook or Slack bot with `SOCKET_SLACK_BOT_TOKEN`. |
| Open or update a Jira task | `SOCKET_JIRA_ENABLED=true` and `SOCKET_JIRA_CONFIG_JSON` | Looks for a task in Jira first. A Jira warning does not change the scan result. |

## Switch to Socket CLI

Developer Surfaces owns the CLI. Customer Engineering checks the switch and the steps to undo it.

| Workflow | Guidance |
| --- | --- |
| Installation | Use `npm install -g socket` or the [native release candidate](../../../README.md#native-release-candidate). Set `SOCKET_CLI_API_TOKEN` in CI. |
| Python TOML/JSON settings | Run `socket scan setup --help`. If it lists `--from-python`, use that flag to import scan defaults. On older versions, pass the settings as scan flags. |
| Try a CI job | Give both jobs the same files. Check the calls they make, their exit codes, and the files they save. Check what they post to GitHub or GitLab. A team still needs to try the switch. |
| Python CLI retirement | Keep the Python job until the team agrees on a support window and a way back. |

### Access and limits

- **Socket token.** To send a scan, use `full-scans:create`. To read one, use `full-scans:list`. To create a diff, use both `diff-scans:create` and `full-scans:list`. To read a diff or its comments, use `diff-scans:list`. Use `report:read` for CycloneDX and `packages:list` for license credits. [API contract][api]
- **Monorepos.** Named workspaces have separate histories. A combined scan has one graph. A single view that shows each part is still a request. [Python reference][python-ref]
- **Facts-only uploads.** Python uses `--only-facts-file` to decide whether to scan. It may still send the manifests it finds or the SBOMs it builds. [Scan selection][python-flow]
- **Notifications.** Python has settings for Slack and Jira. Teams and custom webhooks are out of scope. [Python config][python-config]

[api]: https://github.com/SocketDev/socket-sdk-js/blob/v4.4.0/openapi.json
[python-config]: https://github.com/SocketDev/socket-python-cli/blob/v2.13.2/socketsecurity/config.py#L473-L489
[python-flow]: https://github.com/SocketDev/socket-python-cli/blob/v2.13.2/socketsecurity/socketcli.py#L745-L749
[python-ref]: https://github.com/SocketDev/socket-python-cli/blob/v2.13.2/docs/cli-reference.md

# Find the Socket CLI command for your Python job

Start with the task you do in [Socket Python CLI][python]. Try the command
on the right in a second job. Keep the same code and policy for both jobs.

## Pick what to scan

| Task | Socket Python CLI | Socket CLI |
| --- | --- | --- |
| Scan the repo | `socketcli --target-path .` | `socket scan create . --report` |
| Skip PyPI files | `socketcli --excluded-ecosystems '["pypi"]'` | `socket scan create --excluded-ecosystems pypi` |
| Include files in `dist` | `socketcli --include-dirs dist` | `socket scan create --include-dirs dist` |
| Check module folders | `socketcli --include-module-folders` | `socket scan create --include-module-folders` |
| Skip a path | `socketcli --exclude-paths 'vendor/**'` | `socket scan create --exclude-paths 'vendor/**'` |
| Scan one app | `socketcli --workspace-name web --sub-path apps/web` | `socket ci --workspace-name web --sub-path apps/web` |
| Show high and critical reach alerts | `socketcli --reach --reach-min-severity high` | `socket scan create --reach --reach-min-severity high` |

Each [named workspace](../../commands/scan/workspace.md) has its own scan
history. Use the same name and paths on the base branch and in the pull
request (PR). Your policy still sets which alerts block the job.

For reach checks in a repo with more than one app, use one CI job per app.
Give each job its own workspace name and pass one `--sub-path`. Run the
same jobs on the base branch and in the PR.

```sh
socket ci --reach --workspace-name web --sub-path apps/web
socket ci --reach --workspace-name api --sub-path apps/api
```

To scan one uv member, run `socket scan create --uv-members packages/api`.
The member needs a `pyproject.toml` file. The workspace needs a `uv.lock` file.

To reuse settings from `socketcli --config socketcli.toml`, follow the
[config guide](config.md). You can copy the repo, branch, and workspace.
Preview the change with `socket scan setup --from-python socketcli.toml --dry-run`.

## Check a pull request

Run `socket ci --report-only-full-scan` on the base branch first to match the
Python CLI's baseline job. The full scan still reports findings and fails on
runtime errors. Then run the PR job.
For the Python examples, set `PR_NUMBER` to the PR number from GitHub.

| Task | Socket Python CLI | Socket CLI |
| --- | --- | --- |
| Check a GitHub PR | `socketcli --scm github --pr-number "$PR_NUMBER"` | `socket ci` |
| Keep the Python CLI's default PR baseline | `socketcli --scm github --pr-number "$PR_NUMBER"` | `socket ci --baseline-strategy repo-head` |
| Block on old alerts too | `socketcli --scm github --strict-blocking` | `socket ci --strict-blocking` |
| Update a GitHub PR comment without a scan | `socketcli --scm github` on `issue_comment` | Run [`socket ci` on new replies](../../commands/ci.md#handle-github-pr-replies). |
| Turn off ignore comments | `socketcli --scm github --disable-ignore` | `socket ci --disable-ignore` |
| Print the PR result as JSON | `socketcli --scm github --enable-json` | `socket ci --json-format python-v1` |
| Check a GitLab merge request | `socketcli --scm gitlab` | `socket ci` |
| Link an Azure PR to its scan | `socketcli --integration azure` | `socket ci` in the [PR build](../../../workflows/azure-pipelines.yml) |
| Check a PR in Buildkite or Bitbucket Pipelines | `socketcli --scm api --target-path .` | `socket ci` |

On Buildkite and Bitbucket Pipelines, `socket ci` reads the PR number and target
branch from the job. For Buildkite it builds the link from the pipeline repo.
Bitbucket can pass the target commit. Without that commit, fetch the target
branch into the local `origin` refs before you run `socket ci`. You can also
pass `--base-commit-sha` or `--base-scan-id`.
To set the PR number yourself, set `BUILDKITE_PULL_REQUEST` or `BITBUCKET_PR_ID`
for that job. Leave the PR number unset for a branch job.

If your Buildkite job posted GitHub comments, run a GitHub Actions PR job for
comments when you switch.

If the Python job uses `GH_API_TOKEN`, pass that secret to Socket CLI as
`SOCKET_CLI_GITHUB_TOKEN`. Use the same account that posted the findings.

Let one job post comments. On GitHub, give that job a token with write
access to PRs. On GitLab, turn on notes with `SOCKET_CLI_ENABLE_GITLAB_MR_NOTES=true`
or status with `SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS=true`.
See [CI settings](../../commands/ci.md) for access rules and merge checks.

With `repo-head`, run a scan on the Socket repository's default branch before
running the PR job. Use the same workspace and scan type for both jobs.

## Read the result

In a PR job, `socket ci --json-format python-v1` shows what the check did.

| `comparison_status` | What to check |
| --- | --- |
| `complete` | Read `decision`. A pass is `pass`. A block is `fail`. |
| `skipped` | The job skipped the scan comparison. The decision is `not-evaluated`. |
| `incomplete` | The result is `unknown`. Check for a missing base scan or an API error. |

A PR with no changes to package files can skip the check and exit with code 0.
Named workspaces still run. Keep blocking on while you test. In Python,
`--disable-blocking` can hide errors from CI.

Socket CLI uses 0 for a pass or warning, 1 for a block, 2 for bad input,
3 for a system error, and 130 if you stop the job. Both tools let you set
the API error code with `--exit-code-on-api-error`.

## Compare scans and save files

Python can check your local code against a saved scan. For
[Socket CLI diffs](../../commands/scan-diff.md), save both scans first.
Use the full scan ID for each scan. `BASE` is the old scan. `HEAD` is the
new scan. For a single scan, replace `SCAN` with its ID. Run the Python report examples in a PR job.

| Task | Socket Python CLI | Socket CLI |
| --- | --- | --- |
| Compare changes | `socketcli --enable-diff --base-scan-id BASE --enable-json` | `socket scan diff BASE HEAD --json` |
| Save the PR result and link | `socketcli --enable-json --json-file diff.json --report-link-file link.txt` | `socket scan diff BASE HEAD --json-format python-v1 --json-file diff.json --report-link-file link.txt` |
| List the files sent | `socketcli --save-submitted-files-list files.json` | `socket scan create --save-submitted-files-list files.json` |
| Save a copy of the files | `socketcli --save-manifest-tar files.tar.gz` | `socket scan create --save-manifest-tar files.tar.gz` |
| Make a GitLab report | `socketcli --enable-gitlab-security` | `socket ci --enable-gitlab-security` |
| Save new alerts as SARIF | `socketcli --sarif-file results.sarif` | `socket scan diff BASE HEAD --sarif --file results.sarif` |
| Save full reach data as SARIF | `socketcli --reach --sarif-scope full --sarif-file full.sarif` | `socket scan reach-sarif .socket.facts.json --file full.sarif` |
| Save license files | `socketcli --legal` | `socket scan diff BASE HEAD --legal` |
| Save FOSSA files | `socketcli --legal --legal-format fossa` | `socket ci --legal-format fossa` |

In a PR job, both exports apply authorized ignore commands to findings from
the head scan while retaining the package inventory. Socket CLI includes the
alert key and manifest path in GitLab finding IDs, so GitLab may show a finding
with a new ID when you first switch from the Python CLI.

To save all reports at once, run the command below. It saves the JSON, a
summary, a link, and a list of parts (SBOM) for the new scan if available.

```sh
socket scan diff BASE HEAD --json-format python-v1 --save-report
```

For a branch scan, run `socket ci --save-report`. The JSON and text files
describe the full scan. Use a base or a pull request for Python-compatible diff
JSON. If a pull request job cannot compare scans, its JSON and text files record
the error.

The Socket CLI command for full SARIF reads a local facts file from a reach scan.
Python’s [`--only-facts-file` option][flow] can still send package files.
Check the list of files sent before you switch.

### Save reach facts and SARIF

To keep the facts file from a CI reach scan, add `--reach-retain-facts-file`.
Save `.socket.facts.json` with the job's artifacts and remove the local copy
before the next scan. For a reach check on its own, run these commands from
the repo root. Use a new path for the SARIF file.

```sh
mkdir -p reports
socket scan reach apps/web --output reports/web.facts.json
socket scan reach-sarif reports/web.facts.json --file reports/web.sarif
```

[Full reach SARIF](../../commands/scan/reach-sarif.md) reads the local facts
file and supports all reach filters. For [diff SARIF](../../commands/scan-diff.md#export-sarif), use
`--sarif-reachability reachable` to show only findings your code can reach.

## Send alerts

Move these settings from the Python job to `socket scan create . --report`.
Give Slack secrets only to trusted CI jobs. Test one job at a time to
avoid duplicate alerts.

| Where | Socket Python CLI | Socket CLI |
| --- | --- | --- |
| Slack webhook | `--slack-webhook URL` or `SOCKET_SLACK_CONFIG_JSON` | Store `SOCKET_SLACK_CONFIG_JSON` as a CI secret with the value `{"url":"WEBHOOK_URL"}`. Remove the old flag. |
| Slack bot | `SOCKET_SLACK_BOT_TOKEN` and `bot_configs` | Keep the token in the `SOCKET_SLACK_BOT_TOKEN` secret. Put `bot_configs` in `SOCKET_SLACK_CONFIG_JSON`. |
| Jira | `SOCKET_JIRA_ENABLED=true` and `SOCKET_JIRA_CONFIG_JSON` | Keep both settings. Socket checks for a task before it makes one. |

Run `socket scan create . --report` to send Slack alerts. If you want warnings
and blocking alerts, keep the default. Set `SOCKET_SLACK_LEVELS` to `block`
if you only want blocking alerts. [Slack setup](../../commands/scan/report.md)

## Get help with a failed scan

Socket CLI has no `--upload-logs` or `--no-upload-logs` flag. Remove these
flags when you switch. To capture a log in CI, run the command with
`SOCKET_CLI_DEBUG=1`. Save stdout and stderr in a CI artifact with limited
access. Remove tokens, webhook URLs, and private data before sharing any
part of the log. In a support case, include the CLI version, the scan link
if available, and the part of the log that shows the error.

## Check token access

| Task | Socket API token scopes |
| --- | --- |
| Send a scan | `full-scans:create` |
| Read a scan | `full-scans:list` |
| Create a diff | `diff-scans:create` and `full-scans:list` |
| Read a diff or its comments | `diff-scans:list` |
| Read a legacy scan comparison | `full-scans:list` |
| Export a CycloneDX SBOM | `report:read` |
| Get license credits | `packages:list` |

If the persisted diff endpoint is unavailable or the token lacks its scopes,
Socket CLI can compare the scans with `full-scans:list`. CI still evaluates the
comparison and writes reports when the legacy response is complete. GitHub PR
and GitLab MR comments require a persisted diff and its scopes.

[python]: https://github.com/SocketDev/socket-python-cli/blob/v2.16.6/docs/cli-reference.md
[flow]: https://github.com/SocketDev/socket-python-cli/blob/v2.16.6/socketsecurity/socketcli.py

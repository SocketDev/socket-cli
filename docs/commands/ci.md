# `socket ci`

Run a security scan in CI. This alias for `socket scan create --report`
uses the default organization for your Socket API token and exits with a
nonzero status if the scan fails your security policy.

```sh
socket ci
```

For a baseline job that reports findings and still fails on runtime errors,
run `socket ci --report-only-full-scan`. The flag only changes the exit status
for findings in full scans. PR comparisons still enforce the configured policy.

PR scans keep the old head unless the scan is for the default branch.
On a push, Socket checks if it tracks the branch.
Use `--no-default-branch` to keep the old head, or
`--default-branch` to set the default branch and its head. You can set
the scan ref with `--branch` and `--commit-sha`. A missing commit keeps
the old head unless you force the update.

When the commit is available locally, Socket CI sends its Git author name
and up to 200 characters of its commit message with the scan.

`socket ci` uses `repo`, `branch`, and `workspace` from
`defaults.scan.create` in `socket.json` when present. Override them for a
run with `--repo`, `--branch`, and `--workspace`. The Socket workspace
scopes both the scan and its automatic baseline lookup.

By default, a PR looks for a scan on its target branch at the base commit.
If you set a branch in `defaults.scan.create`, CI also checks that branch
for the same commit before looking for scans on earlier commits. The
`--branch` flag sets the branch for the new scan. To select a baseline
explicitly, use one of these flags.

```sh
socket ci --base-scan-id "$SCAN_ID"
socket ci --base-commit-sha "$BASE_SHA"
```

Both flags force a comparison even on source-only changes. For a full commit
SHA, Socket uses the latest saved scan for that commit. If there is none,
it checks up to 100 local commits along the first-parent chain. The job
fails if it finds no scan.

To keep the Python CLI's automatic PR baseline, use
`socket ci --baseline-strategy repo-head`. It compares with the newest saved
scan of the same type and workspace on the Socket repository's default branch.
This can be newer than the PR's base commit, so source-only PRs also run a
comparison. The API token needs repository read access (`repo:list`) in addition
to full-scan access. Run a matching default-branch scan before the first PR
comparison. `--base-scan-id` and `--base-commit-sha` override the strategy.

To give a monorepo component its own scan and PR baseline, run from the
repository root. Use the same name and subpaths on branch and PR builds.

```sh
socket ci --workspace-name web --sub-path apps/web --sub-path packages/ui
```

For a repository named `shop`, this scans both directories under `shop-web`.
Add `--reach` to check both folders in one run. A linked project can still be
checked if your app uses it.
Each named workspace runs a comparison even on source-only PRs. It posts its own
overview and security comments on the checkout's pull or merge request.

Use `socket ci --exclude-paths 'vendor/**'` to skip files in both scans
and reach checks. Globs start at each `--sub-path` or the working directory.
Repeat the flag to skip more paths. A change to an excluded file alone
does not count as a manifest change.

Run `socket ci --force-scan` to check a PR even if only code changed.
This keeps the same base and rules.

On pull requests, use `--strict-blocking` to fail when a blocking alert is
present on an unchanged dependency as well as when the PR introduces one:

```sh
socket ci --strict-blocking
```

Strict blocking is off by default. `--disable-blocking` takes precedence and
keeps findings from failing the job.

Run `socket ci --reach --reach-output-file job.json` to keep a new facts file.
Pick a different name for each job. CI will not replace a file.
Add `--reach-retain-facts-file` only if you also need the shared `.socket.facts.json`.

Use `--reach` to check which flaws your code can hit. This runs even if
only code changed. Use one folder per run. The same reach flags work with
`socket scan create`. CI picks a base scan of the same type. Run `--reach`
on the base branch too.

```sh
socket ci --reach --reach-min-severity high --reach-incomplete-analysis-as-error
```

The severity sets what to check. Your policy still decides what blocks the PR.
The last flag treats a partial check as an error if it can't rule out a hit.
With `--disable-blocking`, a failed reach check falls back to a regular scan.

Use `--auto-manifest` to include locally generated manifests for supported
projects. Run `socket ci --help` for all options.

By default, `socket ci` skips a PR comparison when a clean checkout has
an available base commit, at least one supported manifest is discoverable, and
no supported manifest or lockfile changed in the PR range. The JSON result is
`{ "ok": true, "skipped": true, "reason": "no-manifest-changes" }` so CI can
distinguish this successful no-op from a clean scan. The command runs a normal
scan when the base commit or file patterns are unavailable, the checkout is
dirty, symlinks or submodules make the inputs uncertain, no supported manifests are discoverable, or auto-manifest generation is
enabled.

Use `--json-format python-v1` to get Python's diff JSON. Run in a PR or pick
a base. See [scan diff](scan-diff.md) for fields and status codes.

For help with a scan, run `socket ci --support-file support.json`.
Use a new file. It lists the CLI version, the result, and the scan ID if known.
A skipped scan shows `no-scan`. A block shows `blocking` even if the job can pass.
The file has no logs, keys, or paths. Socket does not send it.
Read it before you share it. Dry runs and PR replies skip this file.

To save all reach results, run `socket ci --reach --sarif-scope full --sarif-file full.sarif`.
Each match gets a row. Add `--sarif-grouping alert` to group them by alert.
Use `--sarif-reachability` to pick `all`, `reachable`, `potentially`, or `reachable-or-potentially`.
This does not change which alerts block the build.

Use `socket ci --reach --sarif-file alerts.sarif --sarif-reachability reachable`
to show just the PR alerts your code can reach. The filter uses this run’s
facts. It does not change which alerts block the PR. If facts are missing
or invalid, the CLI reports an error and skips the SARIF file.

Save files from the same PR scan, even when a rule blocks it.

```sh
socket ci --save-report --sarif-file alerts.sarif --save-submitted-files-list files.json
```

`--save-report` writes `socket-report.json`, `socket-summary.txt`,
`socket-report-link.txt` (when there is a link), and `socket-sbom.json`.
Pick just the files you need with `--json-file`, `--summary-file`,
`--report-link-file`, or `--sbom-file`. If the check skips or the diff is
incomplete, Socket writes only the status JSON and summary. This also
applies to FOSSA exports. A failed write fails the job unless you set
`--disable-blocking`.

Use `--legal` to add a license list or `--legal-format fossa` for FOSSA files.
Use `--enable-gitlab-security` to save `gl-dependency-scanning-report.json`.
Use `--save-manifest-tar inputs.tar.gz` to keep the files sent to Socket.

On GitHub pull request runs, pass a GitHub token with pull request write
permission in `SOCKET_CLI_GITHUB_TOKEN`, `GITHUB_TOKEN`, or `GH_TOKEN`. The
command posts an overview and a security findings comment, and updates them on
reruns. Socket renders these comments from the PR diff scan using the
Socket API token. The token needs `full-scans:list`, `diff-scans:create`,
and `diff-scans:list` for the diff and its comments.

Set `SOCKET_CLI_DISABLE_OVERVIEW_COMMENT=true` or
`SOCKET_CLI_DISABLE_SECURITY_COMMENT=true` to skip either comment.

GitLab merge request notes are opt-in. Set
`SOCKET_CLI_ENABLE_GITLAB_MR_NOTES=true` in a GitLab merge request pipeline to
let `socket ci` publish and update the same overview and security notes. This
opt-in avoids duplicate notes when a managed Socket integration already posts
them. The pipeline needs `CI_SERVER_URL`, `CI_API_V4_URL`,
`CI_MERGE_REQUEST_IID`, `CI_MERGE_REQUEST_PROJECT_ID`, and
`CI_MERGE_REQUEST_PROJECT_URL`. Notes are written to the target project,
including for merge requests from forks.

For a personal or project access token, set `SOCKET_CLI_GITLAB_TOKEN` (or
`GITLAB_TOKEN`) to a token with the `api` scope and at least Developer access
to the target project. `CI_JOB_TOKEN` cannot create merge request notes through
GitLab's [Notes API](https://docs.gitlab.com/api/notes/) (job-token access is
limited to selected endpoints), so it is not sufficient for publishing. Do not
expose a long-lived access token to untrusted fork pipelines.
The Socket API token still needs `full-scans:list`, `diff-scans:create`, and
`diff-scans:list` to fetch the diff and rendered comments.

GitLab commit status is also opt-in. Set
`SOCKET_CLI_ENABLE_GITLAB_COMMIT_STATUS=true` to publish a status for the
pipeline's `CI_PROJECT_ID` and `CI_COMMIT_SHA`. Merge request pipelines use the
pipeline commit, including a merge train commit. Source-only runs report
`skipped` when no dependency manifests changed. Completed runs distinguish
blocking findings from findings reported with `--disable-blocking`. Incomplete
comparisons still report a failed status. Completed statuses link to the report
when a URL is available. In a GitLab branch pipeline, use
`--report-only-full-scan` with the commit-status opt-in to publish the full scan
result. The status reports findings without blocking.
Status publication errors are reported separately and do not change the scan's
exit status. The GitLab access token needs `api` scope and Developer access to
the pipeline project. `CI_JOB_TOKEN` cannot write commit statuses.

To change the target project's merge policy, also set
`SOCKET_CLI_ENABLE_GITLAB_MERGE_PIPELINE_CHECK=true`. This separately opts in
to requiring successful pipelines before merge. It updates the target project
(`CI_MERGE_REQUEST_PROJECT_ID`) and requires Maintainer access. Leave this
variable unset if Socket should report scan results without changing project
settings.

To run `socket ci` in Azure Pipelines, copy the
[Azure Pipelines example](../examples/workflows/azure-pipelines.yml) to your repo. Define
`SOCKET_CLI_API_TOKEN` as a secret pipeline variable. For Azure Repos, add the
pipeline as a build validation branch policy; Azure Repos does not use YAML `pr`
triggers. If a PR base scan is unavailable, `socket ci` still uploads and
reports a full scan, but skips PR diff comments and diff-based blocking until a
reliable baseline exists.

Azure validation builds use the target parent of the merge commit when the
other parent matches the PR source commit. The diff scan carries the PR URL.
The full-scan API accepts the provider and PR number only for PR attribution.
With `--json-format python-v1`, a missing baseline produces an incomplete
comparison. An upload error or blocking scan keeps its own exit code.

## Set up GitHub Actions

Add `SOCKET_CLI_API_TOKEN` as a repo secret. From your repo, use npm and
the GitHub CLI to lock the CLI and its dependencies. All four files use the
same lock. Each job installs the CLI before it reads your app.

```sh
(
  set -e
  dir=$(mktemp -d)
  trap 'rm -r -- "$dir"' EXIT
  npm install --prefix "$dir" --package-lock-only --ignore-scripts --save-exact socket@latest
  gh variable set SOCKET_CLI_LOCK < "$dir/package-lock.json"
)
```

To upgrade, run these steps with the new version. Copy the files you need
to `.github/workflows/`. Set the push list to the branches your PRs target.

1. [Save a base scan](../examples/workflows/github-actions-push.yml) on each push.
   Let the first run finish on each branch before you check a PR.
2. [Check PRs](../examples/workflows/github-actions.yml). Make `socket-security`
   a required check. Keep that name for this job alone.
3. To [handle ignore commands](#handle-github-pr-replies) right away, add the
   [reply job](../examples/workflows/github-actions-comments.yml).

For apps with their own lockfiles, use the [monorepo file](../examples/workflows/github-actions-monorepo.yml)
alone. List each folder under `apps/` by name in `matrix.app`. Remove a
name when you delete its folder. The job fails if a folder is missing or is a link.
This file saves a base for each app on push and checks changed apps on PRs.
It posts no comments. Require `socket-security` to check all apps at once.
For a shared lockfile, scan the whole repo.

GitHub withholds the key on fork PRs. If the check is required, a maintainer
can review the changes and scan them on a branch in your repo. Keep the key
out of untrusted runs. When you update the checkout action, use the same commit
in each file.

## Post GitHub results from Buildkite

Use a trusted job on GitHub.com. Never give fork jobs or untrusted code
a write token. Set both of these in the trusted job only.

- Set `SOCKET_CLI_ENABLE_BUILDKITE_GITHUB_COMMENTS=true`.
- Give `SOCKET_CLI_GITHUB_TOKEN` pull request write access.

CI checks the source repo, Git origin, and PR head. It skips forks, closed
PRs, old builds, and jobs with no `BUILDKITE_PULL_REQUEST_REPO`.
A new run updates the same comment for that workspace.

## Link a PR from another CI tool

If CI cannot find the PR, pass its details and a base.

```sh
socket ci --pr-host github.com --pr-owner team --pr-repo shop --pr-number 42 --base-scan-id BASE
```

Use `github.com`, `gitlab.com` or `bitbucket.org`. The repo must match
`origin`. You can also set `--base-commit-sha` in place of the scan ID.
These flags add a link. They do not post comments.

## Handle GitHub PR replies

Run `socket ci` when someone posts a PR comment. It can update the list of
findings without a new scan or a Socket API key. The scan result stays the
same. Run the PR scan again to get a new result.

The [reply job](../examples/workflows/github-actions-comments.yml) shares a queue
with the PR scan so the two jobs can't edit the same comment at once.
Keep PR code out of the reply job.

Post `@SocketSecurity ignore npm/lodash@4.17.11` on the first line of a
new comment. Use `@SocketSecurity ignore-all` to hide all alerts that
allow it. Socket adds a 👍 when it updates the findings.

With `strict`, GitHub must confirm that the author can write to the repo.
By default, Socket also accepts the repo owner if the check fails. Use
the same setting in both jobs. To turn off replies, pass `--disable-ignore`
to both jobs.

Run the PR scan once with Socket CLI before you switch. Older comments
can group several alerts in one row. Socket leaves them alone because
it can't tell which alerts must stay.

For a named workspace, add `--workspace-name web --sub-path .` to the
reply job. Use the name from the PR scan.

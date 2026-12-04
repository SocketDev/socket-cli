# `socket ci`

Run a security scan in CI. This alias for `socket scan create --report`
uses the default organization for your Socket API token and exits with a
nonzero status if the scan fails your security policy.

```sh
socket ci
```

Use `--auto-manifest` to include locally generated manifests for supported
projects. Run `socket ci --help` for all options.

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

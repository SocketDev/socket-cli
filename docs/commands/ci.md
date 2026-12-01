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

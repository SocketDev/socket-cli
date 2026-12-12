# Switch from Socket Python CLI

Try `socket` in one CI job. Keep your old `socketcli` job so you can switch back.

```sh
npm install -g socket
socket --version
socket ci --help
```

Use the same version in CI each time. Pick one with the flags you need. To run without Node.js, use the
[native release candidate](../../../README.md#native-release-candidate).
If you install both, `command -v socket` shows which one runs.

## Move a job

| Job | Socket CLI command |
| --- | --- |
| Scan a repo (`socketcli --target-path .`) | `socket scan create . --report` |
| Check a pull request (PR) | Run `socket ci` in the PR job. Add `--json-format python-v1` to keep the Python JSON format. |
| Check one workspace | `socket ci --workspace-name web --sub-path apps/web`. Use the same name and paths on the base branch. |
| Save a legal report (`socketcli --legal`) | `socket scan diff "$BASE_SCAN_ID" "$HEAD_SCAN_ID" --legal`. See [output files](../../commands/scan-diff.md#save-the-socket-legal-bundle). |

Reuse your `SOCKET_SECURITY_API_TOKEN` secret. If you set both tokens,
Socket CLI uses `SOCKET_CLI_API_TOKEN`. Set scan defaults with `socket scan setup`.

## Try both jobs

1. Keep the Python job as the required check. Scan the PR’s base commit first.
   Run both jobs on the same commit with the same policy. Save each job’s files
   in its own folder.
2. Let only the Python job post comments. On GitHub, set
   `SOCKET_CLI_DISABLE_OVERVIEW_COMMENT=true` and
   `SOCKET_CLI_DISABLE_SECURITY_COMMENT=true` on the Socket CLI job.
   On GitLab, leave notes and status updates off. [CI settings](../../commands/ci.md)
3. Try one PR that should pass and one that should fail. Check that both jobs scan the same files and use the same base scan.
   Compare their alerts, exit codes, and reports. If they match, make Socket CLI
   the required check. Let only that job post comments.

To switch back, restore the old Python job and its settings. Let it post
comments again, make its check required, and rerun it on the same commit.

## Proposed support window

Once the features ship, keep both CLIs for at least one stable release cycle.
Developer Surfaces checks the Socket CLI release. Before support ends, Customer
Engineering checks that a customer can switch and switch back.

If the product owner agrees to end support, tell teams which versions they can use.
Give them the notice period, the end date, and a contact.

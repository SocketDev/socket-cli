# Switch from Socket Python CLI to Socket CLI

Try one GitHub pull request (PR) first. Run both jobs on the same code.
Keep the Python job as the required check while you test.

## Set up the new job

Install Socket CLI and check that it has the flags you need.

```sh
npm install -g socket
socket --version
socket ci --help
```

Pin the version you tried. For example, replace `VERSION` in
`npm install -g socket@VERSION` with the number you saw.
To run without Node.js, see the [native release candidate](../../../README.md#native-release-candidate).

Reuse the `SOCKET_SECURITY_API_TOKEN` secret. If you also set
`SOCKET_CLI_API_TOKEN`, Socket CLI uses that one.
If you use a Python config file, [copy your scan settings](config.md) first.

## Run both jobs

Run `socket ci` on the base branch first. This gives Socket a scan to
check the PR against. For a [named workspace](../../commands/scan/workspace.md),
use the same name and paths in both runs.

Keep your Socket Python CLI job. In this example, set `PR_NUMBER` to the
PR number from the GitHub event.

```sh
socketcli --target-path . --scm github --pr-number "$PR_NUMBER"
```

In a new GitHub Actions job, check out the same PR. Socket CLI reads the
PR number from GitHub. Turn off both comments so only the Python job posts.

```sh
export SOCKET_CLI_DISABLE_OVERVIEW_COMMENT=true
export SOCKET_CLI_DISABLE_SECURITY_COMMENT=true
socket ci
```

If a script reads the output of `socketcli --enable-json`, use
`socket ci --json-format python-v1` in the new PR job.
For other hosts, see [CI settings](../../commands/ci.md).

## Check the results

1. Try one PR that should pass and one that should block. Use the same policy.
2. Save each job’s files in its own folder. Check the files sent, the base
   scan, the alerts, and the exit code.
3. Check the JSON if you use it. A PR with no changes to package files may
   skip the check and exit with code 0. Look for `comparison_status` of
   `complete` and a `decision` of `pass` to confirm a clean pass.

## Make the switch

When both jobs give the results you expect, make Socket CLI the required check.
Turn off the Python job. Remove the two comment settings from the new job.
Give its GitHub token write access to PRs so it can post comments.

To switch back, restore the Python job and its settings. Make it required
again. Turn off the new job and rerun the Python job on the same commit.

## Plan for Python CLI support

The proposed plan keeps both tools for at least one stable release cycle
after the new features ship. Developer Surfaces checks the release.
Customer Engineering checks that a team can switch and switch back.

If the product owner agrees to end support, give teams time to switch.
Share the end date, which version to use, and who can help.

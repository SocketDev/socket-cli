# CLI reference

## Sign in

Run `socket login`. If you see a choice, pick the access you need.

- Choose **Read alerts, packages, and threats** to look up risks.
- Choose **Upload and compare scans** to run `socket scan create`,
  `socket scan diff`, or `socket ci` on repos you can scan.

If you see a link, open it on the same computer. Keep the command
running while you pick your org in the browser. To change your choice,
run `socket login` again.

Some builds only grant read access. Links shown with prompts off also
give read access only. To scan in either case, set `SOCKET_CLI_API_TOKEN`
to a token with scan access. In CI, store the token as a secret.

### Use a saved API token

On a Mac, run `socket login --with-token` to save a token in Keychain.
Paste it at the hidden prompt or pipe it in.

Sign in to the [1Password CLI](https://www.1password.dev/cli/get-started)
and [copy a field link](https://www.1password.dev/cli/secret-references#step-1-get-secret-references).
For Bitwarden, [unlock the vault](https://bitwarden.com/help/cli/#unlock),
set `BW_SESSION`, and [find the item ID](https://bitwarden.com/help/cli/#list).

```sh
socket login --from op --ref 'op://Work/Socket/password'
socket login --from op --ref 'tag:socket-api-token'
socket login --from op --ref 'tag:socket-api-token,work'
socket login --from bitwarden --ref '<item-id>'
```

If you use tags, one 1Password item must have all of them. Socket uses
its password field. If you move the tags, run login again.

Socket reads the Bitwarden item's password. Run
[`bw sync`](https://bitwarden.com/help/cli/#sync) after you change the token
in another Bitwarden app.

See [what Socket saves](credential-storage.md#what-socket-saves).

For upgrades, check the [access needed for `socket fix`](commands/fix.md).
For paid patches, see the [patch guide](commands/patch/README.md).

## Help and flags

Run `socket --help` to find a command. To see its flags, add `--help`.
For example, run `socket fix --help`.

| Flag | What it does |
| --- | --- |
| `--json` or `--markdown` | Choose how to print the results. |
| `--dry-run` | Preview what the command would do. |
| `--debug` | Show logs to help find a problem. |
| `--max-old-space-size` | Limit the space Node.js gives to old objects. |
| `--max-semi-space-size` | Limit each space Node.js uses for new objects. |

### Native builds

To print all help, use the flag your build lists in `socket --help`.
Look for `--help-text` or `--help-full`.

In builds with menus, use `-n` or `--no-interactive` to skip prompts.
This does not approve changes. CI and agents skip prompts by default.

If your build lists `--header`, use `--header=full` for the full view.
Use `--header=compact` for one line. CI uses this view by default.
To hide the header, use `--no-header`, `--header=no`, or `--header=none`.

## Socket Firewall

Native builds with Firewall support can check packages as you install them.
For example, `socket pip install requests` runs `sfw pip install requests`.
Socket reads its own flags first. Use `socket pip -- --help` to pass
`--help` to pip.

Socket looks for `sfw` on your `PATH` first. If it finds no copy, it uses
the built-in one. Set `SOCKET_CLI_API_TOKEN` or `SOCKET_API_TOKEN` for
Enterprise. Socket does not pass your saved login to `sfw`.

| Tool group | Commands |
| --- | --- |
| JavaScript | `socket npm`, `socket npx`, `socket pnpm`, `socket yarn` |
| Python | `socket pip`, `socket uv` |
| Rust | `socket cargo` |
| Go (Enterprise on Linux) | `socket go` |
| Ruby (Enterprise) | `socket gem`, `socket bundle`, `socket bundler` |
| .NET (Enterprise) | `socket nuget` |

This mode does not wrap Maven, Gradle, or Poetry.
[Check Firewall support for your tool](https://github.com/SocketDev/firewall-release/wiki#support-matrix).

### `socket sfw on`

Adds aliases that run npm and npx through Socket Firewall. In v1, put `sfw` on
your `PATH` first. Open a new Bash or Zsh session to use the aliases.

### `socket sfw off`

Removes the npm and npx aliases. Open a new Bash or Zsh session to use npm
and npx without those aliases.

### `socket wrapper`

> [!CAUTION]
> This command is deprecated. Use [`socket sfw on`](#socket-sfw-on) or
> [`socket sfw off`](#socket-sfw-off).

## Settings

Use `projectIgnorePaths` in a version 2 [`socket.yml`](https://docs.socket.dev/docs/socket-yml)
file to keep paths out of reports.

## Environment variables

Socket 1 checks npm for updates. Native builds with update alerts check
GitHub Releases in the background. The next time you run the CLI, it can
show a new build for your system.

| Name | What it does |
| --- | --- |
| `NO_UPDATE_NOTIFIER` | Turn off the startup update check. |
| `SOCKET_CLI_ACCEPT_RISKS` | Accept risks when Socket runs a package manager. |
| `SOCKET_CLI_ALLOW_PIP_OPTIONS` | Set this to `1` to allow extra pip options in a trusted Conda file. |
| `SOCKET_CLI_API_TOKEN` | Use this Socket token in place of your saved login. |
| `SOCKET_CLI_CONFIG` | Pass settings as a JSON object. |
| `SOCKET_CLI_FORCE_UPDATE_NOTIFIER` | Set this to `1` to skip the update cache. |
| `SOCKET_CLI_GITHUB_API_URL` | Set the GitHub API URL. |
| `SOCKET_CLI_GITHUB_TOKEN` | Give Socket access to a GitHub repo. You can also use `GITHUB_TOKEN` or `GH_TOKEN`. |
| `SOCKET_CLI_GIT_USER_EMAIL` | Set the Git email. The default is `github-actions[bot]@users.noreply.github.com`. |
| `SOCKET_CLI_GIT_USER_NAME` | Set the Git name. The default is `github-actions[bot]`. |
| `SOCKET_CLI_NO_API_TOKEN` | Turn off the default Socket token. |
| `SOCKET_CLI_NPM_PATH` | Set the full path to the npm folder. |
| `SOCKET_CLI_ORG_SLUG` | Pick a Socket org by its slug. |
| `SOCKET_CLI_SOCKET_PATCH_PATH` | Give a standalone build the path to `socket-patch`. |
| `SOCKET_CLI_VIEW_ALL_RISKS` | Show all risks when Socket runs npm or npx. |
| `SOCKET_COANA_MIRROR_URL` | Set an HTTPS mirror for the reachability engine. |

For trusted Conda files, the extra pip options allow file includes (`-r`,
`-c`), HTTP and HTTPS indexes, `--no-index`, and SHA-256, SHA-384, or SHA-512 hashes.

## Related tools

- [Find the Socket CLI command for your Python job](migration/python-cli/workflow-matrix.md).
- [Read the Socket API guide](https://docs.socket.dev/reference).
- [Get the Socket GitHub App](https://github.com/apps/socket-security).
- [Use the Socket SDK for JavaScript](https://github.com/SocketDev/socket-sdk-js).

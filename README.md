# Socket CLI

[![Socket Badge](https://socket.dev/api/badge/npm/package/socket)](https://socket.dev/npm/package/socket) <!-- coverage-badge:start --><picture><img src="assets/coverage.svg?v=4b7ce6d0e5bf" height="20" alt="Coverage" /></picture><!-- coverage-badge:end -->

[![Follow @SocketSecurity](assets/badge-follow-x.svg)](https://twitter.com/SocketSecurity)
[![Follow @socket.dev on Bluesky](assets/badge-follow-bluesky.svg)](https://bsky.app/profile/socket.dev)

Fix security flaws in the packages you use. If you can’t upgrade yet,
check for a patch for your version.

## Fix, patch, and scan

Run these commands in your project folder. To preview local changes,
use `socket fix --all --no-apply-fixes` or `socket patch scan --dry-run`.

| Goal | Command |
| --- | --- |
| [Upgrade packages with known flaws](docs/commands/fix.md). | `socket fix --all` |
| [Apply available patches](docs/commands/patch/README.md). | `socket patch scan` |
| [Scan the project and see the report](docs/commands/scan/README.md). | `socket scan create . --report` |

Free patches need no sign-in.
[Check access for fixes and scans](docs/cli-reference.md#sign-in).

## Install

The **Node CLI** needs Node.js >=18.20.8. We recommend Node.js 26 or later.

| Package manager | Node CLI |
| --- | --- |
| pnpm | `pnpm add -g socket` |
| npm | `npm install -g socket` |

[Download the standalone Native Preview](docs/install.md#standalone-downloads). It runs without Node.js.

Run `socket --version` to check the install.
[Get install help](docs/install.md).

## Guides

- [Find a command](docs/commands/README.md).
- [Look up flags and settings](docs/cli-reference.md).
- [Switch from Socket Python CLI](docs/migration/python-cli/README.md).
- [Build Socket CLI from source](docs/development.md).

## License

Socket CLI uses the [MIT license](LICENSE).

<br/>
<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/socket-combomark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/socket-combomark-light.svg">
    <img width="324" height="104" alt="Socket" src="assets/socket-combomark-light.svg">
  </picture>
</div>

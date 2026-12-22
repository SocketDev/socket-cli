# Install Socket CLI

[Pick an install command](../README.md#install). The `-g` flag lets you run
`socket` from any folder.

If pnpm can’t find its global bin folder, run `pnpm setup` and open a new
shell. If `socket` goes missing when you switch Node.js versions, run the
install command again. Tools like [fnm](https://github.com/Schniz/fnm),
[mise](https://mise.jdx.dev/), and [nvm](https://github.com/nvm-sh/nvm)
can keep separate sets of tools for each version.

For npm projects, [`socket optimize`](commands/optimize.md#update-dependencies)
needs npm 10.8.2 or later.

## Bash tab completion

Run `socket install completion`. Follow the steps it prints for your shell.

## Native preview

The preview runs on Macs with Apple silicon. It also runs on Linux with
glibc and on Windows. Both support x64 and ARM64.

The pnpm and npm commands install a Node.js launcher.
Keep optional packages on so it can get the right file for your system.

The preview replaces the global `socket` command. To switch back, use the
same tool you used to install it.

| Package manager | Switch back to Socket 1 |
| --- | --- |
| pnpm | `pnpm add -g socket@1` |
| npm | `npm install -g socket@1` |

## Standalone downloads

You can run a standalone build without Node.js. Check
[GitHub Releases](https://github.com/SocketDev/socket-cli/releases) for
a file that fits your system. Some releases only ship on npm.

### Verify a native download

For releases with `SHA256SUMS`, use the [GitHub CLI](https://cli.github.com/)
to check who built the file. Set `file` to the path of your download.
Set `commit` to the full commit ID for the release tag.

```sh
gh attestation verify "$file" --repo SocketDev/socket-cli \
  --signer-workflow SocketDev/socket-cli/.github/workflows/publish-npm.yml \
  --source-ref refs/heads/v1.x --source-digest "$commit"
```

If the check fails or the build record is missing, stop. Do not run the file.

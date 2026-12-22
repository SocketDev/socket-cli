# Build Socket CLI

Use the [Node.js version](../src/sea/.node-version) and
[pnpm version](../.config/release-tools.json) used in CI.
Run these commands from the repo root.

```sh
pnpm install --frozen-lockfile
pnpm run build
node bin/cli.js --help
```

## Add an npm override

In Claude Code, run [`/make-override`](../.claude/skills/make-override/SKILL.md)
with a package name. You can add a version. The skill checks the license
and helps you write and test the new code.

Run `pnpm run check:overrides` to check the local packages. Before you
change a pin, [test the npm release](../.claude/skills/make-override/references/checks.md#check-a-published-version)
in a clean app. [See how each build picks a package](commands/optimize.md#where-packages-come-from).

## Edit the header

[Open the designer](../dev/README.md#build-and-preview) to edit the logo.
Then [save the art and build the preview](../dev/README.md#save-the-art).

## Check images

Run `pnpm run check:assets` to check PNG and SVG files. Run
`pnpm run assets:optimize` to save smaller files. Both commands take
a file or folder, as in `pnpm run check:assets assets`.

- **SVG files.** Sharp draws both versions at 1× and 2×. Every pixel
  must match. If the check fails, it shows the first pixel that changed
  and the count from BlazeDiff. Termless checks each frame it captures
  before it builds an animation.
- **PNG files.** Header sprites and snapshots must match pixel for pixel.
  For other PNGs, Slimdeer must score at least 0.99 on each color and
  alpha channel in the SSIM check. BlazeDiff must find no pixels over
  its 0.05 threshold.

The smallest file that passes wins. Oxipng wins a tie. If the check can’t
verify a smaller file, it keeps the original. Use `--lossless` to keep
every pixel in every PNG. The first lossless run downloads and checks
Oxipng, then saves it for later runs.

Run `pnpm run test:assets` to test the images and sprites.

## Development environment variables

| Name | What it does |
| --- | --- |
| `SOCKET_CLI_API_BASE_URL` | Set the Socket API URL. It defaults to `https://api.socket.dev/v0/`. |
| `SOCKET_CLI_API_PROXY` | Set the API proxy. The CLI also reads `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, and `http_proxy`. |
| `SOCKET_CLI_API_TIMEOUT` | Set the API time limit in milliseconds. |
| `SOCKET_CLI_DEBUG` | Turn on debug logs. |
| `DEBUG` | Choose which [debug](https://socket.dev/npm/package/debug) logs to show. |

For help with downloads behind a proxy, see [network access](commands/scan/README.md#network-access).

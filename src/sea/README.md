# Socket CLI Node 27 SEA

This prototype builds a standalone `socket` executable with Node 27. It embeds the application and tool files in Node's virtual file system (VFS), so startup does not install npm packages or download helper tools.

A release config is required at `.config/release.json`, `release.json`, or `.release.json`; release tools fail closed if it is missing, invalid, or conflicting. The shared policy supports `stable-from-hint` and `prerelease-only`; SEA builds require `prerelease-only`. Its `versionHint` is the intended final release version (`2.1.1`), so the published versions remain `2.1.1-rc.N`. The v1.x release workflow selects major version 1 and does not promote this track to a stable release.

## Release recovery

The npm workflow reserves the version tag and stages the verified package files. It does not create a GitHub release. Approve each stage ID with `pnpm run approve:npm <id>`; the command uses the repository’s pinned pnpm for stage commands and dispatches `release-github.yml`. That workflow waits until every package for the version is public before publishing the GitHub release.

| npm status | Action |
| --- | --- |
| `validating` | Wait, then retry the same stage ID. |
| `staged` | Approve with the same stage ID. |
| `published` | Do not stage again. Retry GitHub finalization with that stage ID. |
| `blocked` or `deleted` | Keep the reserved tag. The version is burned; prepare the next version. |

If a workflow stops before showing a stage ID, find the existing stage in its logs or npm before starting another release. Never rerun staging for a reserved tag. Changelogs start at the last public version, so changes from burned attempts carry forward. The first prerelease uses the latest stable release as its baseline; only a repository with no published release uses all history.

## Why Node SEA

The CLI already runs on Node. SEA keeps that runtime and uses Node's VFS to embed JavaScript and supporting files in one executable. This prototype has not benchmarked SEA against `@yao-pkg/pkg`, `nexe`, or Bun's compiler. Node 27 SEA is experimental, so the current choice is a prototype decision rather than a claim that it is the best production packager.

## Build

```sh
pnpm build:sea
```

The native CLI runs on Node <!-- socket-sea-node-version:start -->`v27.0.0-alpha.0.5.0`<!-- socket-sea-node-version:end -->.
The build and release jobs check each Node archive against its SHA-256 hash in `.config/release-tools.json`. A missing hash or a mismatch stops the job before it unpacks the file. When staging a release built before these pins were added, the job can use the workflow revision’s pin for the same archive.
Use `/bump-sea-node <version>` to update Node. It checks Node’s signature on `SHASUMS256.txt` before it saves the new hashes. Use `/bump-socket` to prepare a CLI release.

When the Node version changes on `v1.x`, [Build Node runtimes](../../.github/workflows/build-node-runtimes.yml) checks for Intel Mac and Alpine Arm64 builds. It makes and tests any missing build. It saves each new build to GitHub Container Registry (ghcr).

Release and native-build jobs use this same Node version. They install the pnpm and npm versions pinned in `.config/release-tools.json`. pnpm packs the tarballs, installs them in a clean consumer for smoke testing, and stages them for release. The native smoke test installs the launcher and its matching platform tarball offline.

Build on the target OS and architecture. The builder supports `darwin`, `linux`, and `win32`, with `x64` and `arm64` archives where Node publishes them. Cross-target builds fail.

The builder creates a private temporary copy of the distribution. It does not replace the checkout's `dist` or `external` directories. It writes the executable and manifest to `build/sea`. Use `--output-dir=<directory>` or `SOCKET_CLI_SEA_OUTPUT_DIR` to select another directory; the command-line option takes precedence.

The builder gets files in parallel. If a step fails, it stops the other downloads and waits for staging to stop before it cleans up.

The builder caches downloads in `~/.cache/socket-sea/downloads` and checks each cache hit against its pinned digest.

### Check for dynamic code

The native build fails if the [lint rule](../../.config/oxlint-plugin/rules/no-dynamic-codegen.mjs)
finds `eval`, `new Function`, or similar calls in the bootstrap, CLI,
OpenTUI, or the `cdxgen` and `synp` workers. There are no exceptions.

The build runs this check before it packs the binary. To check a saved
staging folder, run `pnpm run check:codegen <stage-directory>`. The folder
must contain `bootstrap.cjs`, `dist/`, `tools/cdxgen/`, and `tools/synp/`.

The npm and native builds use [Ata](../../scripts/rolldown/validators.mjs) to compile
one bundle for `socket.yml` v1 and v2 and reachability facts. The CLI sets defaults
and converts YAML values before the checks. It leaves reachability data as is.
The [native build](../../scripts/sea/rolldown-static-code.mjs) also uses OpenTUI’s
built-in pack and unpack code. It skips OpenTUI’s unused syntax-highlighting
worker, which runs code from a string. The lint rule rejects workers with
`eval: true`.

## Embedded tools

See [what ships in each build](../../dev/README.md#what-ships).
The SEA includes both Socket Firewall editions. The builder checks each
file against its pinned SHA-256, checks the OS and CPU, then runs each
copy with `--version` in the smoke test.

The build embeds `socket-patch` and `uv` when a verified payload exists for the target. The scan command uses `SOCKET_CLI_UV_PATH` when set. Otherwise, it extracts embedded `uv` to a temporary directory when needed.

The bundled `cdxgen` generates SBOMs from npm lockfile v3 and Yarn Classic projects. Yarn Classic needs an existing `node_modules` directory for Synp. The manifest records source verification and third-party notices.

Rolldown creates a notice inventory from each bundled dependency graph. Some pinned packages omit their license text from npm; exact package-version entries in `.config/rolldown.cdxgen-sea.config.mjs` and `scripts/sea/rolldown-provenance.mjs` supply the missing text. A dependency bump cannot reuse a mismatched entry, so the inventory records a missing-text obligation. README files are not used as license text or shipped as notice documents.

Python and JVM runtimes and the .NET SDK remain external.

### npm overrides

The build packs the tracked files in each [override](../commands/optimize/packages/npm/).
It stores each package, its license, and a list of hashes in the binary.
The build skips untracked files. Add new files to Git before you build.

[`socket optimize`](../../docs/commands/optimize.md) checks each hash before
it writes a package to the app. It leaves the rest in the binary.

### Coana

Socket downloads Coana the first time a command needs it and reuses the
download for the rest of that run. Coana fetches Spar for reachability scans
and the facts tools for JVM and .NET SBOMs as needed.
## Manifest

Each successful build writes a manifest beside the executable. It records the target, Socket and Node versions, file digests, bundled tools, third-party notices, and available capabilities. Read the manifest's `capabilities` and notice `obligations` before using a bundled tool. The npm prerelease package uses the `rc-2.1.1` dist-tag; it does not use `latest` or `next`.

## Prototype status

Use the executable's `--version` output and the adjacent manifest's recorded Socket and Node versions to identify a build. Artifact size, digest, signature status, bundled tools, and capabilities depend on the build inputs and target; inspect the generated manifest for those values. The prototype remains experimental. Production signing, notarization, release provenance, and target qualification are incomplete.

## Native terminal tests

See [native command help](../../dev/README.md) for the preview, animation,
resize behavior and terminal checks.

`pnpm test:sea` builds the host executable with the Node version in `src/sea/.node-version` when the executable is missing or build inputs change. It reuses a current build for test-only changes.

Run `pnpm snapshots` to verify the terminal screenshots and print the HTML report path. Use `pnpm snapshots:termless:refresh` to refresh the images, `pnpm snapshots:vite:refresh` for Vitest unit snapshots, or `pnpm snapshots:refresh` for both.

```sh
SOCKET_CLI_NATIVE_TEST_ARTIFACTS=build/native-test-artifacts/run-1 pnpm test:sea test/integration/src/commands/cli.native.test.mts test/integration/src/commands/cli-behavior.native.test.mts
node scripts/test/terminal-report.mts --artifacts build/native-test-artifacts/run-1 --output build/native-test-artifacts/run-1/index.html
```

Choose a fresh run directory each time; it stores checkpoint PNG/SVG files, the animation, and signing receipt. When Apple Developer ID credentials are set, `pnpm test:sea` signs OpenTUI before bundling it and signs the CLI before running tests. Both use the same Apple Team ID. CI shares signing secrets only with trusted runs.

Terminal images trim unused rows while preserving internal spacing. Each animation uses a shared height across its checkpoints.

### Build, test, and publish the RC

`pnpm build:sea` selects the host OS and architecture automatically. The builder checks help and version output and runs `patch --version` where available. It generates SBOMs for npm and Yarn Classic fixtures.

`socket sea smoke-test` verifies VFS integrity. It checks the bundled Node and uv versions and removes the extracted executables. Run `pnpm test:sea` for the native suite.

The release workflow tests each platform package with the launcher from the same build.
On Alpine x64, it checks the Node download against its SHA-256 pin and builds the CLI on Alpine.
The launcher runs `@socketsecurity/socket-cli-linux-x64-musl`. The binary needs `libatomic` and `libstdc++`.

Run **Build Node runtimes** to build Node for Intel Macs or Alpine ARM64.
It skips versions already in GHCR and stores new builds there after testing them.
This job does not ship the CLI for those platforms.

Use the existing publish workflow. To rehearse from a v1 checkout, choose **publish**, **dry-run**, and release major **2**. To release, prepare and merge the RC version first. The publish job stages verified platform tarballs before the launcher under `rc-2.1.1`. Approve platform stage IDs first and the launcher last with `pnpm run approve:npm <stage-id>`.

For the first release of a new name, an npm organization maintainer must provision a short-lived granular token with write permission to create public packages in the `@socketsecurity` scope. It does not need 2FA bypass. Store it as `NPM_FIRST_STAGE_TOKEN` in the protected GitHub `publish-npm` environment. CI checks package names against the public registry before reserving the tag and supplies the token only for first-time native staging. Approval uses maintainer 2FA.

Once each package exists, configure trusted staging for subsequent releases:
`npm trust github @socketsecurity/<package> --repository SocketDev/socket-cli --file publish-npm.yml --environment publish-npm --allow-stage-publish`. Remove the bootstrap token when the initial stages are complete. Configure trust near the next publish since unused new connections expire after two days. See [npm stage](https://docs.npmjs.com/cli/v11/commands/npm-stage/) and [trusted publishers](https://docs.npmjs.com/trusted-publishers/).

### Check the Mac build with Apple

For a trial, run **Publish to npm registry** on `v1.x`. Pick **notarize-macos** and turn off **dry-run**. This builds the current Mac CLI and sends it to Apple. It does not tag or publish a release. Leave **dry-run** on to build without signing or sending anything to Apple.

Every native release checks that the Mac CLI and its OpenTUI library have signatures from our Apple team before it can stage on npm. Retries use the same package. If that package is missing the OpenTUI signature, prepare a new RC. The protected job needs `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. It waits up to 20 minutes for Apple, then checks the bare executable’s online notarization ticket with `codesign`. See the run summary for the file hash, submission ID and Apple’s verdict. Use `xcrun notarytool log <id>` with release credentials for the full log.

Before launch, use a browser to download `socket-darwin-arm64` on a stock Mac with Gatekeeper on. Check that `xattr -p com.apple.quarantine socket-darwin-arm64` prints a value. Run `chmod +x socket-darwin-arm64`, then `./socket-darwin-arm64 --version` and a command that opens an OpenTUI prompt. Keep the Mac online for the first run. A bare binary cannot carry a stapled ticket.

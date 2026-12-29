#!/usr/bin/env bash
set -euo pipefail

: "${RUNNER_TEMP:?Set RUNNER_TEMP to the pack output directory}"
: "${VERSION:?Set VERSION to the stable release version}"

node scripts/release/installer-version.mts
mkdir -p "$RUNNER_TEMP/dist"
backup=$(mktemp -d "$RUNNER_TEMP/stable-pack.XXXXXXXX")
cp package.json README.md "$backup/"
restore() {
  cp "$backup/package.json" "$backup/README.md" .
  rm -rf -- "$backup"
}
trap restore EXIT

jq --arg expected "$VERSION" '
  (.socket.publish.npm.version // .version) as $version
  | if $version == $expected then
      .version = $version | del(.private, .socket.publish, .socketCliPrereleaseVersion)
    else
      error("Prepared npm version does not match the selected release")
    end
' "$backup/package.json" > "$backup/prepared-package.json"
cp "$backup/prepared-package.json" package.json
node scripts/release/pin-readme-assets.mts

export SOCKET_SEA_BUILD=false SOCKET_SEA_DIST_DIR=''
export INLINED_SOCKET_CLI_VERSION="$VERSION"

pack() {
  local package=$1
  shift
  env INLINED_SOCKET_CLI_PUBLISHED_BUILD=1 "$@" pnpm run build:dist
  pnpm pack --pack-destination "$RUNNER_TEMP/dist"
  PKG="$package" node .github/scripts/smoke-test-tarball.mts
}

pack socket
pack @socketsecurity/cli INLINED_SOCKET_CLI_LEGACY_BUILD=1
pack @socketsecurity/cli-with-sentry INLINED_SOCKET_CLI_SENTRY_BUILD=1

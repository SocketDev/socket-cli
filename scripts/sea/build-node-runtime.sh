#!/usr/bin/env bash
set -euo pipefail

target=${1:?Expected a Node runtime target}
version=${2:?Expected a Node version}
output=${3:?Expected an absolute output directory}

case "$target" in
  darwin-x64)       platform=darwin; arch=x64;   machine=x86_64 ;;
  linux-arm64-musl) platform=linux;  arch=arm64; machine=aarch64 ;;
  *) echo "Unknown Node runtime target: $target" >&2; exit 1 ;;
esac
test "$(uname -m)" = "$machine"

source="node-$version"
root="$source-$target"
archive="$root.tgz"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/node-build.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"

download="$source.tar.xz"
checksum=${4:?Expected the Node source SHA-256}
[[ "$checksum" =~ ^[a-f0-9]{64}$ ]]
curl --fail --silent --show-error --retry 3 \
  --output "$download" "https://nodejs.org/dist/$version/$download"
if [[ "$platform" = darwin ]]; then
  printf '%s  %s\n' "$checksum" "$download" | shasum -a 256 --check
else
  printf '%s  %s\n' "$checksum" "$download" | sha256sum -c -
fi

tar -xJf "$download"
(
  cd "$source"
  python3 --version
  rustc --version
  cargo --version
  df -h .
  ./configure --dest-cpu="$arch" --without-npm --v8-enable-temporal-support
  # V8's largest compile steps can exhaust memory at four jobs on these runners.
  make -j 3
)

mkdir -p "$root/bin"
install "$source/out/Release/node" "$root/bin/node"
install -m 644 "$source/LICENSE" "$root/LICENSE"
COPYFILE_DISABLE=1 tar -czf "$archive" "$root"

# Exercise the packaged bytes and the same VFS mode the CLI uses.
mkdir smoke
cd smoke
tar -xzf "../$archive"
runtime="$PWD/$root/bin/node"
if [[ "$platform" = darwin ]]; then
  test "$(lipo -archs "$runtime")" = x86_64
  deployment_target="$(xcrun vtool -show-build "$runtime" | awk '$1 == "minos" { print $2 }')"
  test "$deployment_target" = "$MACOSX_DEPLOYMENT_TARGET"
else
  # The ELF loader selects the libc, even when gcompat is installed.
  readelf -lW "$runtime" | grep -F "Requesting program interpreter: /lib/ld-musl-$machine.so.1]"
fi
test "$("$runtime" -p 'process.platform + "/" + process.arch + "/" + process.version')" = "$platform/$arch/$version"
printf 'embedded Node runtime check\n' > message.txt
zip -q assets.zip message.txt
cat > main.cjs <<'JS'
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
if (readFileSync(join(__dirname, 'message.txt'), 'utf8') !== 'embedded Node runtime check\n') {
  process.exitCode = 1
}
JS
cat > sea.json <<'JSON'
{
  "main": "main.cjs",
  "output": "smoke-test",
  "disableExperimentalSEAWarning": true,
  "useVfs": true,
  "vfsArchive": "assets.zip"
}
JSON
"$runtime" --build-sea sea.json
if [[ "$platform" = darwin ]]; then
  codesign --force --sign - smoke-test
fi
rm message.txt assets.zip main.cjs sea.json
./smoke-test
mv "../$archive" "$output/$archive"

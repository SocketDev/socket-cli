#!/usr/bin/env bash
# Install the verified Socket Firewall and wrap the package managers present on this runner.
set -euo pipefail

pins=scripts/sea/stage/sfw-pins.json
version=$(jq -er '.version' "$pins" | tr -d '\r')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
commands=(npm yarn pnpm pip uv cargo)
if [[ -n "${SOCKET_API_KEY:-}" ]]; then
  repo=SocketDev/firewall-release
  prefix=sfw
  commands+=(gem bundler nuget)
  [[ "$RUNNER_OS" != Linux ]] || commands+=(go)
else
  repo=SocketDev/sfw-free
  prefix=sfw-free
fi

case "$RUNNER_OS-$RUNNER_ARCH" in
  Linux-X64) target=linux-x86_64 ;;
  Linux-ARM64) target=linux-arm64 ;;
  macOS-X64) target=macos-x86_64 ;;
  macOS-ARM64) target=macos-arm64 ;;
  Windows-X64) target=windows-x86_64.exe ;;
  *) echo "Unsupported Socket Firewall target: $RUNNER_OS-$RUNNER_ARCH" >&2; exit 1 ;;
esac
asset="$prefix-$target"
digest=$(jq -er --arg asset "$asset" '.assets[$asset]' "$pins" | tr -d '\r')
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]

temp=$RUNNER_TEMP
if [[ "$RUNNER_OS" == Windows ]]; then temp=$(cygpath -u "$temp"); fi
dir=$(mktemp -d "$temp/socket-firewall.XXXXXX")
bin="$dir/sfw"
if [[ "$RUNNER_OS" == Windows ]]; then bin+=.exe; fi
url=$(gh api "repos/$repo/releases/tags/v$version" --jq ".assets[] | select(.name == \"$asset\") | .browser_download_url")
curl -fsSL "$url" -o "$bin"
if command -v sha256sum >/dev/null; then checksum=(sha256sum); else checksum=(shasum -a 256); fi
(cd "$dir" && echo "$digest  ${bin##*/}" | "${checksum[@]}" -c -)
chmod +x "$bin"

shims="$dir/shims"
mkdir "$shims"
for command in "${commands[@]}"; do
  real=$(command -v "$command") || continue
  {
    echo '#!/usr/bin/env bash'
    # Nested package-manager invocations must reach the original tools.
    printf 'shims=%q\n' "$shims"
    cat <<'SH'
path=:$PATH:
path=${path//:"$shims":/:}
path=${path#:}
export PATH=${path%:}
SH
    printf 'exec %q %q "$@"\n' "$bin" "$real"
  } > "$shims/$command"
  chmod +x "$shims/$command"
  if [[ "$RUNNER_OS" == Windows ]]; then
    printf '@echo off\r\nset "PATH=;%%PATH%%;"\r\nset "PATH=%%PATH:;%s;=;%%"\r\nset "PATH=%%PATH:~1,-1%%"\r\n"%s" "%s" %%*\r\n' \
      "$(cygpath -w "$shims")" "$(cygpath -w "$bin")" "$(cygpath -w "$real")" > "$shims/$command.cmd"
  fi
done
if [[ "$RUNNER_OS" == Windows ]]; then shims=$(cygpath -w "$shims"); fi
echo "$shims" >> "$GITHUB_PATH"
if [[ "$prefix" == sfw ]]; then echo "SOCKET_API_KEY=$SOCKET_API_KEY" >> "$GITHUB_ENV"; fi

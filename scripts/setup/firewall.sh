#!/usr/bin/env bash
# Install the verified Socket Firewall and wrap the package managers present on this runner.
set -euo pipefail

version=1.16.1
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
case "$asset" in
  sfw-linux-x86_64) digest=2edbf26d4812f7bd22f198e5ff0ac9fd685af739124939d80d45e5090e95300e ;;
  sfw-linux-arm64) digest=15883dc6a9b49db9c478014c5a507e71603fb616f03242db1764f78b1c124dc7 ;;
  sfw-macos-x86_64) digest=dee1720aaf9bb6f38231ea95d53a8b1cba4b41e18d61e83f2cbba3caf6204cd7 ;;
  sfw-macos-arm64) digest=fd5e8189448a579ee1fc87540d3b396096af57fc1307ace96cf274430c8eb854 ;;
  sfw-windows-x86_64.exe) digest=6e4db7adb0d6813b7fe3f11b7c30cdab56a9b9fbbd059e1c354362dcb927fc9f ;;
  sfw-free-linux-x86_64) digest=302353af088475ef0aa85afaffe67ef42bd564c437208c92c6a753bc3c4c901d ;;
  sfw-free-linux-arm64) digest=2e49fcb3246093983bb3468abf392d74f6883de6c40658842d84f4ffc8d42a4e ;;
  sfw-free-macos-x86_64) digest=e3de70acf897947c34003b6bad2cb99096251a6d2b2be3c5b705d542f73e8c21 ;;
  sfw-free-macos-arm64) digest=13df606a3eb5ca277f4bd7edd59f68f030c401d305c35e7ebf4a49df9c46bd57 ;;
  sfw-free-windows-x86_64.exe) digest=7dae7d5deea08c9324c6be447cf5ee308aeb2029cbde264b1aaa6db27a592251 ;;
esac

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

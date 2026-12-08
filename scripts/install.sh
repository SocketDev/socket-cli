#!/bin/sh
# Install the latest published native RC, or pin one with SOCKET_CLI_VERSION.
set -eu

fail() {
  echo "Socket CLI: $*" >&2
  exit 1
}

install_socket() (
  case "$(uname -s)/$(uname -m)" in
    Darwin/arm64) asset=socket-darwin-arm64 ;;
    Linux/x86_64) asset=socket-linux-x64 ;;
    Linux/aarch64|Linux/arm64) asset=socket-linux-arm64 ;;
    *) fail 'Supported platforms are Apple silicon and glibc Linux on x64 or ARM64.' ;;
  esac
  if [ "$(uname -s)" = Linux ]; then
    getconf GNU_LIBC_VERSION >/dev/null 2>&1 || fail 'Linux requires glibc.'
  fi
  command -v jq >/dev/null 2>&1 || fail 'Install jq to read GitHub release metadata.'
  repository=SocketDev/socket-cli
  api="https://api.github.com/repos/$repository/releases"
  rc_pattern='^([0-9]+\.){2}[0-9]+-rc\.[0-9]+$'
  default_version=2.1.1-rc.1
  version=${SOCKET_CLI_VERSION:-}
  install_dir=${SOCKET_INSTALL_DIR:-"$HOME/.local/bin"}
  mkdir -p "$install_dir"
  [ ! -d "$install_dir/socket" ] || fail "Install destination is a directory: $install_dir/socket"
  temp=$(mktemp -d "$install_dir/.socket-install.XXXXXXXX")
  trap 'rm -rf "$temp"' EXIT
  trap 'exit 1' HUP INT TERM

  if [ -z "$version" ]; then
    page=1
    while :; do
      curl -fsSL "$api?per_page=100&page=$page" -o "$temp/list"
      jq -e 'type == "array"' "$temp/list" >/dev/null || fail 'Invalid GitHub release list.'
      if jq -e 'length == 0' "$temp/list" >/dev/null; then
        version=$default_version
        break
      fi
      jq --arg asset "$asset" --arg rc "$rc_pattern" 'first(.[] | select(
        .immutable == true and .prerelease == true and .draft == false
        and (.tag_name | startswith("v") and (ltrimstr("v") | test($rc)))
        and any(.assets[]; .name == $asset and .state == "uploaded")
      ))' "$temp/list" > "$temp/release"
      if [ -s "$temp/release" ]; then
        version=$(jq -er '.tag_name | ltrimstr("v")' "$temp/release")
        break
      fi
      page=$((page + 1))
    done
  fi
  jq -en --arg v "$version" --arg rc "$rc_pattern" '$v | test($rc)' >/dev/null || fail "Expected a version such as $default_version."
  if [ ! -s "$temp/release" ]; then
    curl -fsSL "$api/tags/v$version" -o "$temp/release"
  fi

  tag=$(jq -er 'select(.immutable == true and .draft == false and .prerelease == true) | .tag_name' "$temp/release") || fail 'Expected an immutable GitHub prerelease.'
  [ "$tag" = "v$version" ] || fail 'Release tag does not match the requested version.'
  digest=$(jq -er --arg name "$asset" '.assets[] | select(.name == $name and .state == "uploaded") | .digest | select(test("^sha256:[0-9a-f]{64}$"))' "$temp/release") || fail "Missing release checksum for $asset."
  curl -fsSL "https://github.com/$repository/releases/download/$tag/$asset" -o "$temp/socket"
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum < "$temp/socket")
  else
    actual=$(shasum -a 256 < "$temp/socket")
  fi
  [ "sha256:${actual%% *}" = "$digest" ] || fail 'Binary failed its SHA-256 check.'
  chmod 755 "$temp/socket"
  mv -f "$temp/socket" "$install_dir/socket"
  echo "Installed Socket CLI ${tag#v} at $install_dir/socket"
)

install_socket

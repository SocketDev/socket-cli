#!/bin/sh
# Install the latest published native RC, or pin one with SOCKET_CLI_VERSION.
set -eu

readonly INSTALL_ORIGIN=https://install.socket.dev

fail() {
  echo "Socket CLI: $*" >&2
  exit 1
}

release_metadata() (
  name=$1
  version=$2
  shift 2
  exec jq -ers --arg name "$name" --arg version "$version" "$@" '
    # SemVer numbers use ASCII digits, with no leading zero except zero itself.
    def decimal: . == "0" or (length > 0 and (test("^0|[^0-9]") | not));

    def rc_version:
      strings | split("-rc.") | select(length == 2) | . as [$core, $rc]
      | ($core | split(".") | length == 3 and all(.[]; decimal))
        and ($rc | decimal);

    def sha256_digest:
      strings | startswith("sha256:") and
        (ltrimstr("sha256:") | length == 64 and (test("[^0-9a-f]") | not));

    # jq -n supplies null for the pin check. Slurp mode supplies a list of documents.
    if . == null then
      $version | rc_version
    else
      select(length == 1) | .[0]
      | select(.immutable == true and .draft == false and .prerelease == true)
      | .tag_name as $tag
      | select($tag | strings | startswith("v") and (ltrimstr("v") | rc_version))
      | select($version == "" or $tag == ("v" + $version))
      | select(.assets | type == "array")
      | [.assets[] | select(.name == $name and .state == "uploaded")]
      | select(length == 1) | .[0].digest | select(sha256_digest)
      | "\($tag) \(.)"
    end
  '
)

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
  default_version=2.1.1-rc.2
  version=${SOCKET_CLI_VERSION:-}
  install_dir=${SOCKET_INSTALL_DIR:-"$HOME/.local/bin"}
  mkdir -p "$install_dir"
  [ ! -d "$install_dir/socket" ] || fail "Install destination is a directory: $install_dir/socket"
  temp=$(mktemp -d "$install_dir/.socket-install.XXXXXXXX")
  trap 'rm -rf "$temp"' EXIT
  trap 'exit 1' HUP INT TERM

  if [ -z "$version" ]; then
    status=$(curl -sSL -w '%{http_code}' "$INSTALL_ORIGIN/cli/latest/$asset" -o "$temp/release")
    case "$status" in
      200) ;;
      # The hosted installer can go live before the metadata route does.
      404) version=$default_version ;;
      *) fail "Release lookup returned HTTP $status." ;;
    esac
  fi
  if [ -n "$version" ]; then
    # Check an explicit or fallback pin before putting it into a URL.
    release_metadata "$asset" "$version" -n >/dev/null \
      || fail "Expected a version such as $default_version."
    curl -fsSL "$api/tags/v$version" -o "$temp/release"
  fi

  # Validate the tag and checksum before passing either value to the shell.
  metadata=$(release_metadata "$asset" "$version" < "$temp/release") \
    || fail "Expected an immutable RC with a valid tag and one SHA-256 checksum for $asset."
  tag=${metadata%% *}
  digest=${metadata#* }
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

#!/bin/sh
# Install the latest published native RC, or pin one with SOCKET_CLI_VERSION.
set -eu

readonly INSTALL_ORIGIN=https://install.socket.dev
readonly NETWORK_ADVICE='Check your network or proxy settings and retry.'

fail() {
  echo "Socket CLI: $*" >&2
  exit 1
}

require_tool() {
  tool=$1
  command -v "$tool" >/dev/null 2>&1 && return
  if [ "$2" = Darwin ]; then
    if [ "$tool" = curl ]; then
      fail 'macOS includes curl in /usr/bin. Add /usr/bin to PATH and retry.' \
        'If curl is missing, run brew install curl, then export PATH="$(brew --prefix curl)/bin:$PATH".'
    fi
    fail "Install $tool with brew install $tool and retry."
  fi

  for manager in apk apt-get dnf yum zypper pacman; do
    command -v "$manager" >/dev/null 2>&1 || continue
    case "$manager" in
      apk) action=add ;;
      pacman) action=-S ;;
      *) action=install ;;
    esac
    fail "Install $tool with sudo $manager $action $tool and retry."
  done
  fail "Install $tool with your Linux distribution's package manager and retry."
}

download_file() {
  curl -fsSL "$1" -o "$2" \
    || fail "$3" "$NETWORK_ADVICE" "$4"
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
  platform=$(uname -s)
  case "$platform/$(uname -m)" in
    Darwin/arm64) asset=socket-darwin-arm64 ;;
    Linux/x86_64) asset=socket-linux-x64 ;;
    Linux/aarch64|Linux/arm64) asset=socket-linux-arm64 ;;
    *) fail 'Use Apple silicon, Linux x64, or Linux ARM64 with glibc.' ;;
  esac
  if [ "$platform" = Linux ] && ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    case "$(ldd --version 2>&1 || true)" in
      *"musl libc"*)
        [ "$asset" = socket-linux-x64 ] || fail 'Linux ARM64 requires glibc.'
        asset=socket-linux-x64-musl
        ;;
      *) fail 'Could not detect glibc or musl on Linux.' ;;
    esac
  fi
  require_tool curl "$platform"
  require_tool jq "$platform"
  repository=SocketDev/socket-cli
  api="https://api.github.com/repos/$repository/releases"
  releases="https://github.com/$repository/releases"
  default_version=2.1.1-rc.3
  version=${SOCKET_CLI_VERSION:-}
  install_dir=${SOCKET_INSTALL_DIR:-"$HOME/.local/bin"}
  mkdir -p "$install_dir"
  executable=$install_dir/socket
  [ ! -d "$executable" ] || fail "Install destination is a directory: $executable"
  temp=$(mktemp -d "$install_dir/.socket-install.XXXXXXXX")
  metadata_file=$temp/release
  binary_file=$temp/socket
  trap 'rm -rf "$temp"' EXIT
  trap 'exit 1' HUP INT TERM

  if [ -z "$version" ]; then
    status=$(curl -sSL -w '%{http_code}' "$INSTALL_ORIGIN/cli/latest/$asset" -o "$metadata_file") \
      || fail "Could not reach $INSTALL_ORIGIN." "$NETWORK_ADVICE"
    case "$status" in
      200) ;;
      # The hosted installer can go live before the metadata route does.
      404) version=$default_version ;;
      *) fail "Release lookup returned HTTP $status from $INSTALL_ORIGIN. Retry or set SOCKET_CLI_VERSION to a published RC from $releases." ;;
    esac
  fi
  if [ -n "$version" ]; then
    # Check an explicit or fallback pin before putting it into a URL.
    release_metadata "$asset" "$version" -n >/dev/null \
      || fail "Expected a version such as $default_version."
    download_file "$api/tags/v$version" "$metadata_file" \
      "Could not fetch metadata for $version." "Verify the RC at $releases."
  fi

  # Validate the tag and checksum before passing either value to the shell.
  metadata=$(release_metadata "$asset" "$version" < "$metadata_file") \
    || fail "Expected an immutable RC with a valid tag and one SHA-256 checksum for $asset."
  tag=${metadata%% *}
  digest=${metadata#* }
  download_file "$releases/download/$tag/$asset" "$binary_file" \
    "Could not download $asset for ${tag#v}." "Verify the asset at $releases/tag/$tag."
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum < "$binary_file")
  else
    actual=$(shasum -a 256 < "$binary_file")
  fi
  [ "sha256:${actual%% *}" = "$digest" ] || fail 'Binary failed its SHA-256 check.'
  mode=install
  if [ -e "$executable" ]; then mode=upgrade; fi
  chmod 755 "$binary_file"
  mv -f "$binary_file" "$executable"
  echo "Installed Socket CLI ${tag#v} at $executable"

  # Older pinned binaries do not handle this installer hook.
  if LC_ALL=C grep -aFq -- '--internal-refresh-bash-completion' "$executable"; then
    active_socket=$(command -v socket || true)
    if [ -n "$active_socket" ] && ! [ "$active_socket" -ef "$executable" ]; then
      mode=refresh
    fi
    "$executable" --internal-refresh-bash-completion "$mode" >/dev/null 2>&1 || true
  fi
)

install_socket

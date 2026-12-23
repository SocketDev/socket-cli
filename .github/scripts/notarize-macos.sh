#!/usr/bin/env bash
# Called only from the protected release job. Never run the downloaded binary.
set -euo pipefail

fail() {
  echo "::error::$1" >&2
  exit 1
}

[[ $# == 1 && -f $1 ]] || fail 'Expected one Mac package.'
: "${APPLE_ID:?Set APPLE_ID for notarization.}"
: "${APPLE_APP_SPECIFIC_PASSWORD:?Set APPLE_APP_SPECIFIC_PASSWORD for notarization.}"
: "${APPLE_TEAM_ID:?Set APPLE_TEAM_ID for notarization.}"

work=$(mktemp -d "${RUNNER_TEMP:?}/notarize.XXXXXX")
trap 'rm -rf "$work"' EXIT
tar -xOf "$1" package/socket > "$work/socket"
tar -xOf "$1" package/signing.json > "$work/signing.json"
opentui_error='The Mac package lacks a signed OpenTUI library from our Apple team. Prepare a new RC from the current v1.x branch.'
tar -xOf "$1" package/manifest.json > "$work/manifest.json" || fail "$opentui_error"
cd "$work"
chmod 755 socket
digest=$(shasum -a 256 socket | awk '{print $1}')
jq -e --arg digest "$digest" '.mode == "developer-id" and .stagedSha256 == $digest' signing.json >/dev/null ||
  fail 'The Mac binary does not match its Developer ID signing receipt.'
jq -e --arg team "$APPLE_TEAM_ID" --slurpfile signing signing.json '
  [.payloads[] | select(.id == "socket-vfs")] as $bundle |
  [.payloads[] | select(.id == "opentui")] as $ui |
  ($bundle | length) == 1 and
  ($signing[0].sourceSha256 | test("^[a-f0-9]{64}$")) and
  $bundle[0].sha256 == $signing[0].sourceSha256 and
  ($ui | length) == 1 and
  $ui[0].teamId == $team and
  $ui[0].file == "dist/opentui/libopentui.dylib" and
  ($ui[0].sha256 | test("^[a-f0-9]{64}$"))
' manifest.json >/dev/null || fail "$opentui_error"

codesign --verify --strict socket
codesign --display --verbose=4 socket 2>signature.txt
if ! grep -q '^Authority=Developer ID Application: ' signature.txt ||
  ! grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" signature.txt; then
  fail 'The Mac binary must be signed by our Developer ID team.'
fi

ditto -c -k --keepParent socket socket.zip
notary() {
  xcrun notarytool "$@" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_SPECIFIC_PASSWORD"
}

# Keep the ID even if the wait times out. Apple may still finish later.
notary submit socket.zip --output-format json > submitted.json
id=$(jq -er '.id | select(test("^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$"))' submitted.json) ||
  fail 'Apple did not return a submission ID.'
printf '### Mac notarization\n\n* Binary SHA-256 %s\n* Apple submission %s\n' "$digest" "$id" >> "$GITHUB_STEP_SUMMARY"
echo "Submitted $digest to Apple as $id."

wait_ok=true
notary wait "$id" --timeout 20m --output-format json > status.json || wait_ok=false
if ! notary log "$id" > log.json; then
  echo '* No final log. Check the submission with Apple.' >> "$GITHUB_STEP_SUMMARY"
  fail "Could not get the Apple log. Run xcrun notarytool log $id with release credentials."
fi
# Keep Apple's verdict and issues with the receipt. Omit individual ticket hashes.
echo >> "$GITHUB_STEP_SUMMARY"
jq -c '{jobId, status, statusSummary, issues}' log.json | sed 's/^/    /' | tee -a "$GITHUB_STEP_SUMMARY"
[[ "$wait_ok" == true ]] || fail "Apple rejected the submission or the wait failed. Check $id."
archive=$(shasum -a 256 socket.zip | awk '{print $1}')
if ! jq -e --arg id "$id" '(.id | ascii_downcase) == ($id | ascii_downcase) and .status == "Accepted"' status.json >/dev/null ||
  ! jq -e --arg id "$id" --arg sha "$archive" '(.jobId | ascii_downcase) == ($id | ascii_downcase) and (.sha256 | ascii_downcase) == $sha and .status == "Accepted"' log.json >/dev/null; then
  fail "Apple did not accept this exact archive. Check submission $id."
fi

# Verify the online ticket for the bare executable before staging it.
codesign --verify --strict --check-notarization socket ||
  fail 'Could not verify the Apple notarization ticket for the Mac binary.'
echo '* Apple notarization ticket verified for the Mac binary.' >> "$GITHUB_STEP_SUMMARY"

#!/bin/bash
# Builds the notch status helper from native/notch into apps/desktop/.notch-helper.
# `pnpm build` runs it, so `electron .` finds the helper beside the checkout and
# electron-builder copies it into Resources/notch (extraResources), where it is signed
# with the app. It needs the Swift compiler of Xcode or its command line tools, which
# packaging the app needs anyway. Without one, or off macOS, it leaves the helper out and
# Manor hides the switch in Settings.
#
#   --require   fail instead of leaving the helper out, for a build that is handed out
#   --debug     include the scripted driver that verification uses to hover, click and
#               take a picture of the surface without a screen capture; never in a release
set -euo pipefail

require=""; debug=""
for arg in "$@"; do
  case "$arg" in
    --require) require=1 ;;
    --debug) debug=1 ;;
    *) echo "build-notch-helper: unknown option $arg" >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")/.."
sources="native/notch"
stage=".notch-helper"
out="$stage/manor-notch"

leave_out() {
  if [ -n "$require" ]; then
    echo "build-notch-helper: $1" >&2
    exit 1
  fi
  echo "[notch] $1, so this build has no notch status surface."
  exit 0
}

[ "$(uname -s)" = "Darwin" ] || leave_out "not macOS"
xcrun --find swiftc >/dev/null 2>&1 || leave_out "no Swift compiler (install Xcode or run xcode-select --install)"

# The same arguments and no newer source means the staged helper is this one.
flags=(-O -swift-version 5 -target "$(uname -m)-apple-macos12.0")
[ -z "$debug" ] || flags+=(-D MANOR_NOTCH_DEBUG)
stamp="$stage/flags"
if [ -x "$out" ] && [ "$(cat "$stamp" 2>/dev/null || true)" = "${flags[*]}" ] \
  && [ -z "$(find "$sources" "$0" -newer "$out" -print -quit)" ]; then
  exit 0
fi

# Built beside its place under its own name, which the linker signs it with, and moved in
# once it passes its own check, so a failed build never leaves a broken helper staged.
mkdir -p "$stage/building"
xcrun swiftc "${flags[@]}" -o "$stage/building/manor-notch" "$sources"/*.swift
"$stage/building/manor-notch" --selftest >/dev/null
mv "$stage/building/manor-notch" "$out"
rmdir "$stage/building"
printf '%s\n' "${flags[*]}" > "$stamp"
echo "[notch] built $out"

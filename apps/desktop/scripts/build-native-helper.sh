#!/bin/bash
# Builds one of Manor's Swift helpers from native/<name> into apps/desktop/.<name>-helper:
#
#   notch      the status surface in the MacBook notch
#   eventkit   Apple Calendar and Reminders, behind macOS's own permission prompt
#   capture    the picture a quick ask takes, with the protected apps left out
#
# `pnpm build` runs it for all, so `electron .` finds them beside the checkout and
# electron-builder copies them into Resources (extraResources), where they are signed
# with the app. It needs the Swift compiler of Xcode or its command line tools, which
# packaging the app needs anyway. Without one, or off macOS, it leaves the helper out and
# Manor hides what needs it.
#
#   --require   fail instead of leaving the helper out, for a build that is handed out
#   --debug     notch only: include the scripted driver that verification uses to hover, click
#               and take a picture of the surface without a screen capture; never in a release
set -euo pipefail

name="${1:-}"; shift || true
case "$name" in
  notch) without="has no notch status surface" ;;
  eventkit) without="cannot connect Apple Calendar or Reminders" ;;
  capture) without="takes no pictures for quick ask" ;;
  *) echo "build-native-helper: unknown helper '$name'" >&2; exit 2 ;;
esac

require=""; debug=""
for arg in "$@"; do
  case "$arg" in
    --require) require=1 ;;
    --debug) debug=1 ;;
    *) echo "build-native-helper: unknown option $arg" >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")/.."
sources="native/$name"
stage=".$name-helper"
out="$stage/manor-$name"

leave_out() {
  if [ -n "$require" ]; then
    echo "build-native-helper: $1" >&2
    exit 1
  fi
  echo "[$name] $1, so this build $without."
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
xcrun swiftc "${flags[@]}" -o "$stage/building/manor-$name" "$sources"/*.swift
"$stage/building/manor-$name" --selftest >/dev/null
mv "$stage/building/manor-$name" "$out"
rmdir "$stage/building"
printf '%s\n' "${flags[*]}" > "$stamp"
echo "[$name] built $out"

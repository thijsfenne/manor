#!/bin/bash
# Runs the built Manor server from a local checkout, keeping the checkout's
# .env, default data/, and auto-runtime.json. Rebuilds atomically before exec
# whenever the bundle is missing, built from a different commit, or older than
# server/shared source files, so it never silently serves stale code.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
server_dir="${repo}/apps/server"
bundle="${MANOR_STABLE_BUNDLE_DIR:-${server_dir}/.stable-bundle}"
case "$bundle" in
  /*) ;;
  *) bundle="${PWD}/${bundle}" ;;
esac
entry="${bundle}/dist/main.mjs"
build_info="${bundle}/build-info.json"

say() { printf '[stable] %s\n' "$*" >&2; }

needs_build=""
if [ ! -f "$entry" ] || [ ! -f "$build_info" ]; then
  needs_build="missing bundle"
else
  head_commit="$(git -C "$repo" rev-parse HEAD 2>/dev/null || true)"
  if [ -n "$head_commit" ]; then
    built_commit="$(node -e '
      const fs = require("node:fs");
      try { process.stdout.write(String(JSON.parse(fs.readFileSync(process.argv[1], "utf8")).commit || "")); }
      catch {}
    ' "$build_info")"
    if [ "$built_commit" != "$head_commit" ]; then
      needs_build="commit ${built_commit:0:7} != HEAD ${head_commit:0:7}"
    fi
  fi
  if [ -z "$needs_build" ]; then
    newer="$(find \
      "${server_dir}/src" \
      "${server_dir}/sqlite/migrations" \
      "${server_dir}/auto-runtime.json" \
      "${server_dir}/package.json" \
      "${server_dir}/scripts/build-bundle.mjs" \
      "${repo}/packages/contracts/src" \
      "${repo}/packages/canvas/src" \
      -type f -newer "$build_info" -print -quit 2>/dev/null || true)"
    if [ -n "$newer" ]; then
      needs_build="source newer than bundle"
    fi
  fi
fi

if [ -n "$needs_build" ]; then
  say "rebuilding server bundle (${needs_build})"
  staging="${bundle}.next.$$"
  previous="${bundle}.old.$$"
  cleanup() { rm -rf "$staging" "$previous"; }
  trap cleanup EXIT
  node "${server_dir}/scripts/build-bundle.mjs" "$staging" >&2
  if [ -d "$bundle" ]; then mv "$bundle" "$previous"; fi
  mv "$staging" "$bundle"
  rm -rf "$previous"
  trap - EXIT
fi

export MANOR_HOST="${MANOR_HOST:-127.0.0.1}"
export MANOR_PORT="${MANOR_PORT:-43179}"
export MANOR_WEB_DIST="${MANOR_WEB_DIST-${repo}/apps/web/dist}"
export MANOR_CHECKOUT_SERVER_DIR="${MANOR_CHECKOUT_SERVER_DIR:-${server_dir}}"
unset MANOR_MCP_COMPILED_DIR

cd "$server_dir"
exec node --optimize-for-size "$entry"

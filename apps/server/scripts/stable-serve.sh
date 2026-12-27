#!/bin/bash
# Runs the built Manor server from a local checkout, keeping the checkout's
# .env, default data/, and auto-runtime.json. Rebuilds atomically before exec
# whenever the bundle is missing, built from a different commit, or older than
# server/shared source files, so it never silently serves stale code. A tree that
# does not build leaves the last good bundle running, and says so in the log: the
# LaunchAgent would otherwise retry the failing build while Manor stays down.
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

# Under the LaunchAgent (MANOR_OWN_NODE=1), strictly use Manor's pinned Node and
# never fall back to another Node on PATH. Outside it, prefer Manor's installed
# Node when present and fall back to PATH so contributors without the setup keep
# working.
node_bin="node"
if [ "${MANOR_OWN_NODE:-}" = "1" ]; then
  manor_node_bin="$(bash "${repo}/scripts/ensure-node.sh" --print-bin)"
  export PATH="${manor_node_bin}:${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"
  node_bin="${manor_node_bin}/node"
else
  manor_node_bin="$(bash "${repo}/scripts/ensure-node.sh" --installed-bin 2>/dev/null || true)"
  if [ -n "$manor_node_bin" ]; then
    export PATH="${manor_node_bin}:${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"
    node_bin="${manor_node_bin}/node"
  fi
fi

needs_build=""
if [ ! -f "$entry" ] || [ ! -f "$build_info" ]; then
  needs_build="missing bundle"
else
  head_commit="$(git -C "$repo" rev-parse HEAD 2>/dev/null || true)"
  if [ -n "$head_commit" ]; then
    built_commit="$("$node_bin" -e '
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
  if "$node_bin" "${server_dir}/scripts/build-bundle.mjs" "$staging" >&2; then
    if [ -d "$bundle" ]; then mv "$bundle" "$previous"; fi
    mv "$staging" "$bundle"
  elif [ -f "$entry" ]; then
    say "the server did not build; starting the previous bundle. Fix the build, then run: pnpm stable:restart"
  else
    exit 1
  fi
  cleanup
  trap - EXIT
fi

export MANOR_HOST="${MANOR_HOST:-127.0.0.1}"
export MANOR_PORT="${MANOR_PORT:-43179}"
export MANOR_WEB_DIST="${MANOR_WEB_DIST-${repo}/apps/web/dist}"
export MANOR_CHECKOUT_SERVER_DIR="${MANOR_CHECKOUT_SERVER_DIR:-${server_dir}}"
unset MANOR_MCP_COMPILED_DIR

cd "$server_dir"
exec "$node_bin" --optimize-for-size "$entry"

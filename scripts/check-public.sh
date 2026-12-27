#!/bin/bash
# Fails when a tracked file holds a private name or a private path.
#
# This repository is public. A maintainer's private names (people, clients, home
# folders, other projects) do not belong in it. The push hook and CI run this check;
# run it by hand with `scripts/check-public.sh`.
#
# The names themselves are not in this file, since listing them here would publish
# them. They are one extended regular expression on the first line of a file on the
# maintainer's own machine: `$MANOR_PRIVATE_NAMES_FILE`, or
# `~/.config/manor/private-names`. Without that file only the stray file check runs.
#
# A hit is either a leak, which you remove, or a place where the publisher's name is
# meant to be, which you add to `allowed` in `scripts/lib/private-names.sh`.
set -euo pipefail
lib="$(cd "$(dirname "$0")" && pwd)/lib"
cd "$(git rev-parse --show-toplevel)"

. "$lib/private-names.sh"

if [ -n "$private" ]; then
  leaks="$({
    git ls-files -z -- . ':!pnpm-lock.yaml' | { xargs -0 grep -InE -i "$private" 2>/dev/null || true; }
    git -c core.quotePath=false ls-files | awk '{ print $0 ":0:" $0 }'
  } | private_lines)"
  if [ -n "$leaks" ]; then
    echo "check-public: private names or paths in tracked files:" >&2
    echo "$leaks" | cut -c1-200 >&2
    exit 1
  fi
fi

# Files that must stay out: sign in state, local settings, a maintainer's notes.
stray="$(git ls-files | grep -E '(^|/)\.env$|\.local(\.|$)|^BRIEFING\.md$|^docs/(PRODUCT\.md|decisions|audits|portfolio-screenshots)|^\.mcp\.json$|(^|/)auth\.json$' || true)"
if [ -n "$stray" ]; then
  echo "check-public: these files must not be tracked:" >&2
  echo "$stray" >&2
  exit 1
fi
if [ -z "$private" ]; then
  echo "check-public: ok (stray files only, no private names file on this machine)"
else
  echo "check-public: ok"
fi

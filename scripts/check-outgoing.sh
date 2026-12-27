#!/bin/bash
# Fails when a commit about to be pushed carries a private mail address as author or
# committer, or a private name in its message, in a line it adds or in a file name, and
# when a pushed branch or tag is named after one. A pushed commit is public for good,
# also when a later one takes the name out again.
#
# The push hook runs this with the remote's name as argument and git's list of pushed
# refs on stdin. The names are the same ones `scripts/check-public.sh` reads, from
# `$MANOR_PRIVATE_NAMES_FILE` or `~/.config/manor/private-names`. Without that file
# there is nothing to judge and the check passes.
#
# GitHub's noreply addresses are fine and are skipped. Commit under one with
# `git config user.email <id>+<login>@users.noreply.github.com`.
set -euo pipefail
lib="$(cd "$(dirname "$0")" && pwd)/lib"
cd "$(git rev-parse --show-toplevel)"

remote="${1:-origin}"
. "$lib/private-names.sh"
[ -n "$private" ] || exit 0

# What a commit adds, as `path:line:text`: its lines, and the names of its files.
added() {
  local show=(git -c core.quotePath=false show --format= --no-renames --no-color --no-ext-diff --no-textconv)
  "${show[@]}" --unified=0 --src-prefix=a/ --dst-prefix=b/ "$1" -- . ':!pnpm-lock.yaml' | LC_ALL=C awk '
    /^diff / { header = 1; next }
    /^@@/ { header = 0; next }
    header && /^\+\+\+ / { file = $0; sub(/^\+\+\+ (b\/)?/, "", file); sub(/\t$/, "", file); next }
    !header && /^\+/ { print file ":1:" substr($0, 2) }' || return 1
  "${show[@]}" --name-only --diff-filter=d "$1" | awk 'NF { print $0 ":0:" $0 }'
}

failed=0
while read -r _ local_oid remote_ref remote_oid; do
  # A deleted ref pushes no commits.
  if [[ "$local_oid" =~ ^0+$ ]]; then continue; fi
  if printf '%s\n' "$remote_ref" | grep -E -i "$private" >/dev/null; then
    echo "check-outgoing: the name of a pushed branch or tag holds a private name" >&2
    failed=1
  fi
  if [[ "$remote_oid" =~ ^0+$ ]]; then
    range=("$local_oid" --not "--remotes=$remote")
  else
    range=("$remote_oid..$local_oid")
  fi

  addresses="$(git log --format='%h %ae%n%h %ce' "${range[@]}" | sort -u \
    | { grep -v '@users\.noreply\.github\.com$' || true; } \
    | { grep -E -i "$private" || true; })"
  if [ -n "$addresses" ]; then
    echo "check-outgoing: these commits carry a private mail address:" >&2
    echo "$addresses" | cut -d' ' -f1 | sort -u >&2
    failed=1
  fi

  for commit in $(git log --format=%h "${range[@]}"); do
    # Not `grep -q`: it stops at the first hit, and the broken pipe would read as no hit.
    if git show -s --format=%B "$commit" | sed -E "s#($publisher)##g" | grep -E -i "$private" >/dev/null; then
      echo "check-outgoing: the message of $commit holds a private name" >&2
      failed=1
    fi
    files="$(added "$commit" | private_lines | cut -d: -f1 | sort -u)"
    if [ -n "$files" ]; then
      echo "check-outgoing: $commit adds a private name in:" >&2
      echo "$files" >&2
      failed=1
    fi
  done

  # A tag with a message is an object of its own, with its own mail address.
  if [ "$(git cat-file -t "$local_oid")" = tag ]; then
    if git cat-file tag "$local_oid" | sed -E -e '1,/^$/{/^tagger /!d;s/^[^<]*<//;s/>.*//;s/.*@users\.noreply\.github\.com$//;}' -e "s#($publisher)##g" \
      | grep -E -i "$private" >/dev/null; then
      echo "check-outgoing: the tag $local_oid holds a private name or mail address" >&2
      failed=1
    fi
  fi
done

if [ "$failed" -ne 0 ]; then
  echo "check-outgoing: rewrite these commits before you push, nothing was sent" >&2
  exit 1
fi
echo "check-outgoing: ok"

# Sourced by `scripts/check-public.sh` and `scripts/check-outgoing.sh`, which describe
# the private names file. Sets `private` to its pattern, empty when there is none.
names_file="${MANOR_PRIVATE_NAMES_FILE:-$HOME/.config/manor/private-names}"
private=""
if [ -r "$names_file" ]; then private="$(head -n 1 "$names_file")"; fi

# A pattern grep cannot read matches nothing, which would pass every check.
if [ -n "$private" ]; then
  pattern_status=0
  printf '\n' | grep -qE -i "$private" 2>/dev/null || pattern_status=$?
  if [ "$pattern_status" -gt 1 ]; then
    echo "$(basename "$0" .sh): the first line of the private names file is not a valid regular expression" >&2
    exit 1
  fi
fi

# The app id, the labels built from it and the repository address carry the
# publisher's name by design, in any file. They are taken out of a line before it
# is judged.
publisher='com\.thijsfenne\.manor[a-z-]*|github\.com/thijsfenne/[A-Za-z-]+'

# Files where the publisher's name itself is meant to be: the licence, the author
# fields, the Expo owner and this file, which spells out the pattern above.
allowed='^(LICENSE|scripts/lib/private-names\.sh|apps/desktop/package\.json|apps/mobile/app\.json|apps/mobile/modules/manor-image-paste/ios/ManorImagePaste\.podspec):'

# Reads `path:line:text` and prints the lines whose text holds a private name.
private_lines() {
  { grep -avE "$allowed" || true; } | LC_ALL=C sed -E "s#($publisher)##g" \
    | { grep -aE -i "^[^:]+:[0-9]+:.*($private)" || true; }
}

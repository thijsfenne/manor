#!/usr/bin/env bash
# PostToolUse hook: warn when hardcoded hex / rgba colors are introduced into
# .ts/.tsx files. Design tokens live in apps/web/src/styles.css (@theme) and
# flow through Tailwind classes and the per-persona --accent variable.
# As a hook it checks only the new content of the edit; `--tracked` checks the repo.
#
# Exempt files — persona colours are runtime DATA, not design tokens. A persona
# wears a hex the user picked; there is nothing to put in styles.css for it:
#   - apps/web/src/persona.ts        seed palette + safeHex fallback
#   - apps/web/src/projectAppearance.ts  the palette a project picks its colour from
#   - apps/web/src/state.ts          UNKNOWN_ACCENT fallback for unknown senders
#   - components/PersonaDialog.tsx   colour field placeholder / swatch
#   - components/ProviderMark.tsx    provider brand colours (Claude coral)
#   - components/AppMarks.tsx        Open in app logos and repo host logos
#   - apps/server/src/agents.ts      seed roster colours
#   - apps/web/test/*, *.test.ts(x)  roster fixtures, and the assertions on them
#   - apps/desktop/src/browserHost.ts  Electron native view background; a chrome
#                                    surface outside the DOM cannot read a CSS token
#   - apps/mobile/src/theme.ts       the native app's own token file (no CSS there)
#   - apps/web/src/colorThemes.ts    the Appearance themes' palettes; written onto the
#                                    tokens at runtime, and drawn on each theme's card
#   - playground/CanvasPlayground.tsx  the sample design it draws in a frame; a design
#                                    brings its own colours, the page around it uses tokens
#   - packages/canvas/src/design.ts  the canvas colour a design starts with once the user
#                                    adds one; stored in the design, not drawn by the app

set -uo pipefail

# Exit 0 when the file may hold a colour literal: an exempt file above, a test
# fixture, or not code at all.
exempt() {
  case "$1" in
    */apps/web/src/persona.ts) return 0 ;;
    */apps/web/src/projectAppearance.ts) return 0 ;;
    */apps/web/src/state.ts) return 0 ;;
    */components/PersonaDialog.tsx) return 0 ;;
    */components/ProviderMark.tsx) return 0 ;;
    */components/AppMarks.tsx) return 0 ;;
    */apps/server/src/agents.ts) return 0 ;;
    */apps/desktop/src/browserHost.ts) return 0 ;;
    */apps/mobile/src/theme.ts) return 0 ;;
    */apps/web/src/colorThemes.ts) return 0 ;;
    */apps/web/src/playground/CanvasPlayground.tsx) return 0 ;;
    */packages/canvas/src/design.ts) return 0 ;;
    */apps/web/test/*|*.test.ts|*.test.tsx) return 0 ;;
    *.tsx|*.ts|*.jsx|*.js) return 1 ;;
    *) return 0 ;;
  esac
}

# A quoted or bracketed hex literal, or a colour function. Lines that are comments
# are skipped afterwards: prose may name rgb() without drawing it.
COLOUR="['\"\`]#[0-9a-fA-F]{3,8}['\"\`]|\\[#[0-9a-fA-F]{3,8}\\]|(rgba?|hsla?|oklch|oklab)\\s*\\("
COMMENT='^([^:]+:)?[0-9]+:\s*(\*|//|/\*)'

hint() {
  echo "Use the @theme tokens in apps/web/src/styles.css (Tailwind classes) or the --accent variable."
  echo "Persona colours are data and belong in the exempt files listed in .claude/hooks/check-colors.sh."
}

# `check-colors.sh --tracked` judges every file under apps/web/src, the app the
# @theme tokens serve, in one pass. The web test suite runs it, so an edit from any
# runtime, not only one that runs this hook, is caught. Outside a git checkout (the
# commit hook's snapshot of the index) it judges the files on disk.
if [ "${1:-}" = "--tracked" ]; then
  if root=$(git rev-parse --show-toplevel 2>/dev/null); then
    list() { git -C "$root" ls-files -z -- apps/web/src; }
  else
    root=$PWD
    list() { (cd "$root" && find apps/web/src -type f -print0); }
  fi
  cd "$root" || exit 1
  listing=$(mktemp) || exit 1
  trap 'rm -f "$listing"' EXIT
  list > "$listing" || { echo "check-colors: could not list apps/web/src" >&2; exit 1; }
  files=()
  while IFS= read -r -d '' file; do
    [ -f "$file" ] && ! exempt "$root/$file" && files+=("$file")
  done < "$listing"
  [ ${#files[@]} -eq 0 ] && exit 0
  # grep exits 1 when nothing matches and 2 when it could not read a file.
  hits=$(grep -nHE "$COLOUR" -- "${files[@]}"); [ $? -gt 1 ] && exit 1
  hits=$(printf '%s\n' "$hits" | grep -vE "$COMMENT" || true)
  [ -z "$hits" ] && exit 0
  { echo "Hardcoded color in apps/web/src:"; echo "$hits"; hint; } >&2
  exit 2
fi

if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

input=$(cat)
file=$(printf '%s' "$input" | jq -r '.tool_input.file_path // empty')
new=$(printf '%s' "$input" | jq -r '.tool_input.new_string // .tool_input.content // empty')

[ -z "$file" ] && exit 0
[ -z "$new" ] && exit 0
exempt "$file" && exit 0

hits=$(printf '%s\n' "$new" | grep -nE "$COLOUR" | grep -vE "$COMMENT" || true)
if [ -n "$hits" ]; then
  { echo "Hardcoded color in $file:"; echo "$hits"; hint; } >&2
  exit 2
fi

exit 0

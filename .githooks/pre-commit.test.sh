#!/bin/sh
# Real Git and pnpm, no provider runtimes or shared-checkout mutations.
set -eu
source_root=$(git rev-parse --show-toplevel)
fixture=$(mktemp -d "${TMPDIR:-/tmp}/manor-hook-test.XXXXXX")
trap 'rm -rf "$fixture"' 0
trap 'exit 1' 1 2 15
# The hook keeps its run folders under TMPDIR. A temp folder of its own keeps this
# test away from the hook runs of real commits on the same machine.
TMPDIR=$fixture/tmp
export TMPDIR
MANOR_HOOK_LOG=$fixture/git-hooks.jsonl
export MANOR_HOOK_LOG
record=$fixture/record
mkdir -p "$TMPDIR" "$record" "$fixture/repo/apps/probe" "$fixture/repo/packages/shared"
install_hooks() {
  mkdir "$1/.githooks"
  cp "$source_root/.githooks/pre-commit" "$source_root/.githooks/check" "$source_root/.githooks/lib.sh" "$source_root"/.githooks/*.mjs "$1/.githooks/"
  chmod +x "$1/.githooks/pre-commit"
}
cd "$fixture/repo"
git init -q
git config user.name 'Manor hook test'
git config user.email 'hook-test@manor.local'
printf 'node_modules/\n' > .gitignore
printf '{"private":true,"packageManager":"pnpm@10.32.1"}\n' > package.json
printf 'packages:\n  - apps/*\n  - packages/*\n' > pnpm-workspace.yaml
cat > apps/probe/package.json <<'EOF'
{"name":"@hook/probe","private":true,"type":"module","scripts":{"test":"node test.mjs"},"dependencies":{"@hook/shared":"workspace:*"}}
EOF
cat > packages/shared/package.json <<'EOF'
{"name":"@hook/shared","private":true,"type":"module","exports":"./index.js"}
EOF
printf 'export default "good"\n' > packages/shared/index.js
printf 'export default 1\n' > apps/probe/own.js
cat > apps/probe/test.mjs <<'EOF'
import assert from 'node:assert/strict'
import value from '@hook/shared'
assert.equal(value, 'good', 'foreign package source must come from the commit index')
// With HOOK_TEST_RECORD set, the probe says it ran, leaves a temp folder behind the
// way a careless test does, notices another probe running beside it, and can be slow.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as nodePath from 'node:path'
const record = process.env.HOOK_TEST_RECORD
if (record) {
  fs.appendFileSync(`${record}/log`, `${process.pid} ${fs.mkdtempSync(nodePath.join(os.tmpdir(), 'leftover-'))}\n`)
  try { fs.mkdirSync(`${record}/running`) } catch { fs.writeFileSync(`${record}/overlap`, '') }
  await new Promise((done) => setTimeout(done, Number(process.env.HOOK_TEST_SLEEP ?? 0) * 1000))
  fs.rmSync(`${record}/running`, { recursive: true, force: true })
}
EOF
pnpm install --offline --ignore-scripts > "$fixture/install.log" 2>&1
git add .
git -c core.hooksPath=/dev/null commit -qm baseline
install_hooks .
git config core.hooksPath .githooks

# Old behavior tests foreign dirty source, although only own.js is being committed.
printf 'export default 2\n' > apps/probe/own.js
git add apps/probe/own.js
printf 'export default "broken"\n' > packages/shared/index.js
if pnpm --stream '--filter=...{./apps/probe}' test > "$fixture/old.log" 2>&1; then
  echo 'FAIL: old working-tree gate unexpectedly accepted broken foreign source' >&2
  exit 1
fi
grep -q 'foreign package source' "$fixture/old.log"
echo 'PASS: old gate rejects foreign dirty source outside the commit'

# --only must ignore even foreign STAGED source and leave it exactly as it was.
git add packages/shared/index.js
foreign_blob=$(git rev-parse :packages/shared/index.js)
git commit --only -qm 'Own content' -- apps/probe/own.js > "$fixture/new.log" 2>&1 || {
  cat "$fixture/new.log" >&2; exit 1;
}
test "$(git rev-parse :packages/shared/index.js)" = "$foreign_blob"
test "$(cat packages/shared/index.js)" = 'export default "broken"'
test "$(git show HEAD:packages/shared/index.js)" = 'export default "good"'
echo 'PASS: isolated gate accepts the same commit and preserves foreign staged work'

# The exact same break, when carried by the commit, must block it.
before=$(git rev-parse HEAD)
if git commit --only -qm 'Broken content' -- packages/shared/index.js > "$fixture/broken.log" 2>&1; then
  echo 'FAIL: isolated gate accepted broken committed content' >&2
  exit 1
fi
grep -q 'foreign package source' "$fixture/broken.log"
test "$(git rev-parse HEAD)" = "$before"
test "$(git rev-parse :packages/shared/index.js)" = "$foreign_blob"
echo 'PASS: isolated gate blocks broken committed content without changing HEAD or index'

# Linked worktrees hand hooks GIT_DIR, and agent shells may export GIT_EDITOR=false.
# A test's git init and rebase --continue must stay isolated from both.
git worktree add -q --detach "$fixture/linked" HEAD
install_hooks "$fixture/linked"
cd "$fixture/linked"
printf 'export default 3\n' > apps/probe/own.js
cat >> apps/probe/test.mjs <<'EOF'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const temp = mkdtempSync(join(tmpdir(), 'hook-git-init-'))
try {
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: temp })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: temp })
  execFileSync('git', ['config', 'user.email', 'test@example.test'], { cwd: temp })
  writeFileSync(join(temp, 'a.txt'), 'base\n')
  execFileSync('git', ['add', '.'], { cwd: temp })
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: temp })
  execFileSync('git', ['checkout', '-qb', 'feat'], { cwd: temp })
  writeFileSync(join(temp, 'a.txt'), 'feat\n')
  execFileSync('git', ['commit', '-qam', 'feat'], { cwd: temp })
  execFileSync('git', ['checkout', '-q', 'main'], { cwd: temp })
  writeFileSync(join(temp, 'a.txt'), 'main\n')
  execFileSync('git', ['commit', '-qam', 'main'], { cwd: temp })
  execFileSync('git', ['checkout', '-q', 'feat'], { cwd: temp })
  try { execFileSync('git', ['rebase', 'main'], { cwd: temp, stdio: 'ignore' }) } catch {}
  writeFileSync(join(temp, 'a.txt'), 'both\n')
  execFileSync('git', ['add', 'a.txt'], { cwd: temp })
  execFileSync('git', ['-c', 'core.editor=true', 'rebase', '--continue'], { cwd: temp, stdio: 'ignore' })
} finally {
  rmSync(temp, { recursive: true, force: true })
}
EOF
git add apps/probe
GIT_EDITOR=false git commit -qm 'Linked worktree' > "$fixture/linked.log" 2>&1 || {
  cat "$fixture/linked.log" >&2; exit 1;
}
test "$(git config --get core.bare)" = false
test "$(git -C "$fixture/repo" config --get core.bare)" = false
echo 'PASS: linked-worktree and GIT_EDITOR=false environment cannot leak into test repositories'

# Two Sessions commit in the same second. The second waits; the probes never overlap.
cd "$fixture/repo"
for name in first second slow; do
  git worktree add -q --detach "$fixture/$name" HEAD
  install_hooks "$fixture/$name"
  printf 'export default "%s"\n' "$name" > "$fixture/$name/apps/probe/own.js"
  git -C "$fixture/$name" add apps/probe/own.js
done
(cd "$fixture/first" && HOOK_TEST_RECORD=$record HOOK_TEST_SLEEP=3 git commit -qm First > "$fixture/first.log" 2>&1) &
first=$!
(cd "$fixture/second" && HOOK_TEST_RECORD=$record HOOK_TEST_SLEEP=3 git commit -qm Second > "$fixture/second.log" 2>&1) &
second=$!
wait "$first" && wait "$second" || { cat "$fixture/first.log" "$fixture/second.log" >&2; exit 1; }
test "$(wc -l < "$record/log")" -eq 2
test ! -e "$record/overlap"
cat "$fixture/first.log" "$fixture/second.log" | grep -q 'waiting for another hook run'
echo 'PASS: two commits at once run their tests one after the other'

# What a test leaves in the temp folder goes with the run, and so does the run folder.
while read -r _ leftover; do test ! -e "$leftover"; done < "$record/log"
test -z "$(ls "$TMPDIR/manor-hooks")"
echo 'PASS: a finished run leaves nothing in the temp folder'

# The installed node_modules wait in the shared git folder for the next run, of any
# worktree, with no file of a commit beside them. That run takes them into its snapshot
# and hands them back: a mark left in them returns, in a kept folder made anew.
kept=$fixture/repo/.git/manor-hook-modules
test -d "$kept/node_modules"
test -z "$(find "$kept" -name node_modules -prune -o -type f -print)"
: > "$kept/apps/probe/node_modules/mark"
kept_before=$(ls -di "$kept")
printf 'export default "again"\n' > "$fixture/first/apps/probe/own.js"
git -C "$fixture/first" commit -qam Again > "$fixture/again.log" 2>&1 || { cat "$fixture/again.log" >&2; exit 1; }
test -e "$kept/apps/probe/node_modules/mark"
test "$(ls -di "$kept")" != "$kept_before"
echo 'PASS: the next run reuses the installed node_modules'

# A file a commit tracks under node_modules would stay with the kept ones, for a later
# snapshot to read. Such a commit installs afresh and leaves the kept ones as they were.
kept_before=$(ls -di "$kept")
mkdir -p "$fixture/first/apps/probe/node_modules"
printf 'export default "tracked"\n' > "$fixture/first/apps/probe/node_modules/tracked.js"
git -C "$fixture/first" add -f apps/probe/node_modules/tracked.js
git -C "$fixture/first" commit -qm Tracked > "$fixture/tracked.log" 2>&1 || { cat "$fixture/tracked.log" >&2; exit 1; }
test "$(ls -di "$kept")" = "$kept_before"
test -z "$(find "$kept" -name tracked.js)"
echo 'PASS: a commit that tracks a file under node_modules shares none with other runs'

# A run that is stopped halfway takes its tests and its folder with it, whether the
# hook is asked to stop, the hook is killed outright, or git itself goes away.
gone() {
  tries=0
  while kill -0 "$test_pid" 2>/dev/null || test -n "$(ls "$TMPDIR/manor-hooks")"; do
    tries=$((tries + 1))
    test "$tries" -lt 40 || { echo "FAIL: $1 left a test or a run folder behind" >&2; exit 1; }
    sleep 0.5
  done
}
for stop in 'TERM hook' 'KILL hook' 'TERM git'; do
  : > "$record/log"
  (cd "$fixture/slow" && exec env HOOK_TEST_RECORD="$record" HOOK_TEST_SLEEP=120 git commit -qm Slow > "$fixture/slow.log" 2>&1) &
  git_pid=$!
  tries=0
  until test -s "$record/log"; do
    tries=$((tries + 1))
    test "$tries" -lt 120 || { cat "$fixture/slow.log" >&2; exit 1; }
    sleep 0.5
  done
  test_pid=$(cut -d' ' -f1 "$record/log")
  hook_pid=$(cat "$TMPDIR"/manor-hooks/pre-commit.*/pid)
  case $stop in
    *hook) kill "-${stop% *}" "$hook_pid" ;;
    *git) kill "-${stop% *}" "$git_pid" ;;
  esac
  if wait "$git_pid"; then echo "FAIL: the commit went through although $stop stopped its tests" >&2; exit 1; fi
  gone "$stop"
  # A stopped hook had the kept node_modules in its run folder, and they went with it.
  case $stop in *hook) test ! -e "$kept" ;; esac
  rmdir "$record/running"
done
echo 'PASS: a stopped run stops its tests and removes its run folder'

# A run folder nobody could clean up names a pid that is gone. The next run removes it,
# and leaves the folder of a run that is still alive.
mkdir "$TMPDIR/manor-hooks/pre-commit.dead" "$TMPDIR/manor-hooks/pre-commit.alive"
echo "$test_pid" > "$TMPDIR/manor-hooks/pre-commit.dead/pid"
echo $$ > "$TMPDIR/manor-hooks/pre-commit.alive/pid"
git -C "$fixture/slow" commit -qm Slow > "$fixture/slow.log" 2>&1 || { cat "$fixture/slow.log" >&2; exit 1; }
test ! -e "$TMPDIR/manor-hooks/pre-commit.dead"
test -d "$TMPDIR/manor-hooks/pre-commit.alive"
echo 'PASS: the next run removes the folder of a run that was killed'

# Docs-only commits skip the hook and still append a structured log entry.
printf '# Notes\n' > "$fixture/first/README.md"
git -C "$fixture/first" add README.md
git -C "$fixture/first" commit -qm 'Docs only' > "$fixture/docs.log" 2>&1 || { cat "$fixture/docs.log" >&2; exit 1; }

# Root package.json helper script edit does not trigger full-suite run on unrelated packages.
printf '{"private":true,"packageManager":"pnpm@10.32.1","scripts":{"helper":"echo hi"}}\n' > "$fixture/first/package.json"
git -C "$fixture/first" add package.json
: > "$record/log"
HOOK_TEST_RECORD=$record git -C "$fixture/first" commit -qm 'Helper script' > "$fixture/helper.log" 2>&1 || { cat "$fixture/helper.log" >&2; exit 1; }
test ! -s "$record/log"

# Verify the structured hook log recorded pass, fail with failedTests, docs-only skip, and no full-suite on helper edit.
node - "$MANOR_HOOK_LOG" <<'EOF'
import { readFileSync } from 'node:fs'
const logPath = process.argv[2]
const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
if (lines.length < 5) throw new Error(`expected at least 5 log entries, got ${lines.length}`)
for (const entry of lines) {
  if (!entry.at || entry.hook !== 'pre-commit' || !entry.branch || !entry.status || typeof entry.durationMs !== 'number') {
    throw new Error(`malformed log entry: ${JSON.stringify(entry)}`)
  }
}
const failed = lines.find((e) => e.status === 'fail' && Array.isArray(e.failedTests) && e.failedTests.some((t) => t.includes('foreign package source')))
if (!failed) throw new Error(`expected failedTests to record assertion failure, got: ${JSON.stringify(lines.filter((e) => e.status === 'fail'))}`)
const passedWithSuite = lines.find((e) => e.status === 'pass' && Array.isArray(e.suites) && e.suites.some((s) => s.dir === 'apps/probe' && s.status === 'pass'))
if (!passedWithSuite) throw new Error('expected pass entry with apps/probe suite record')
const docsSkip = lines.find((e) => e.status === 'skip' && e.reason === 'docs-only')
if (!docsSkip) throw new Error('expected docs-only skip entry')
EOF
echo 'PASS: hook runs append structured JSONL records and narrow root package.json helper edits'

# Log rotation caps file size by moving the old log to .1 when over MANOR_HOOK_LOG_MAX_BYTES.
printf '# More notes\n' >> "$fixture/first/README.md"
git -C "$fixture/first" add README.md
MANOR_HOOK_LOG_MAX_BYTES=200 git -C "$fixture/first" commit -qm 'Rotate log' > "$fixture/rotate.log" 2>&1 || { cat "$fixture/rotate.log" >&2; exit 1; }
test -s "$MANOR_HOOK_LOG.1"
test "$(wc -l < "$MANOR_HOOK_LOG")" -eq 1
echo 'PASS: hook log rotates when over the size cap'

# What `pnpm check` passed on the working tree is not run again by the commit of the same
# code, in any worktree. A change runs it again, and a failure is never remembered.
cd "$fixture/first"
printf '{"private":true,"packageManager":"pnpm@10.32.1","scripts":{"typecheck":"true"}}\n' > package.json
git add --all
git -c core.hooksPath=/dev/null commit -qm 'Hooks and typecheck'
printf 'export default "checked"\n' > apps/probe/own.js
: > "$record/log"
HOOK_TEST_RECORD=$record sh .githooks/check > "$fixture/check.log" 2>&1 || { cat "$fixture/check.log" >&2; exit 1; }
test "$(wc -l < "$record/log")" -eq 1
git diff --cached --quiet
HOOK_TEST_RECORD=$record git commit -qam Checked > "$fixture/checked.log" 2>&1 || { cat "$fixture/checked.log" >&2; exit 1; }
test "$(wc -l < "$record/log")" -eq 1
grep -q 'already passed on exactly this code' "$fixture/checked.log"
printf 'export default "changed"\n' > apps/probe/own.js
HOOK_TEST_RECORD=$record git commit -qam Changed > "$fixture/changed.log" 2>&1 || { cat "$fixture/changed.log" >&2; exit 1; }
test "$(wc -l < "$record/log")" -eq 2
printf 'export default "broken"\n' > packages/shared/index.js
for attempt in check commit; do
  if [ "$attempt" = check ]; then set -- sh .githooks/check; else set -- git commit -qam Broken; fi
  if "$@" > "$fixture/broken-again.log" 2>&1; then echo "FAIL: $attempt accepted broken code" >&2; exit 1; fi
  grep -q 'foreign package source' "$fixture/broken-again.log"
done
echo 'PASS: a commit skips what the check passed on the same code, and nothing else'

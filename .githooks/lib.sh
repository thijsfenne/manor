# Shared by pre-commit and pre-push. Sourced, never run on its own.
#
#   hook_begin <name>     waits for the lock, then makes the run folder $hook_dir and
#                         points TMPDIR into it. Call it from inside the repository.
#   hook_clean_git_env    unsets Git hook/editor variables so test repos stay isolated.
#   hook_run <command>    runs one step so that a signal, or git going away, stops
#                         everything the step started.
#
# One hook run at a time per clone, across all its worktrees. A run installs and tests
# on every core, and several Sessions committing in the same minute stacked until the
# suites that wait on a real server failed on load alone. The lock is a flock on a
# file in the shared git folder. The kernel drops it when this shell is gone, however
# it went, so a crashed or killed run can never leave a lock behind.
#
# Everything a run writes lives in its run folder: the snapshot, and through TMPDIR
# every temp folder a test forgets to remove. One rm at the end takes all of it. Only
# the node_modules pre-commit installs outlive a run that ended by itself. See there.
#
# The wait for the lock ends well before Manor gives up on a commit, after ten minutes
# (commitFiles in apps/server/src/sessionGit.ts). A run that got the lock later than
# that would be stopped in the middle of its tests, with nothing to show for the wait.

hook_now_ms() {
  perl -MTime::HiRes=time -e 'printf "%.0f", time()*1000' 2>/dev/null || printf '%s000' "$(date +%s)"
}

# Captures hook metadata (start time, branch, cwd) before GIT_* env is cleared.
hook_init() {
  hook_name=$1
  hook_cwd=$(pwd)
  hook_start_ms=$(hook_now_ms)
  hook_lock_wait_ms=0
  hook_install_ms=
  hook_reason=
  hook_summary=
  hook_output_file=
  hook_suites=
  hook_logged=0
  hook_branch=${MANOR_HOOK_BRANCH:-}
  if [ -z "$hook_branch" ]; then
    hook_branch=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)
  fi
  if [ -z "$hook_branch" ]; then
    hook_sha=$(git rev-parse --short HEAD 2>/dev/null || true)
    if [ -n "$hook_sha" ]; then hook_branch="detached@$hook_sha"; else hook_branch=unborn; fi
  fi
}

# Appends one structured JSONL record to ~/.manor/logs/git-hooks.jsonl (or $MANOR_HOOK_LOG).
# Best-effort and idempotent: never fails a commit or push.
hook_write_log() {
  [ "${hook_logged:-0}" -eq 1 ] && return 0
  hook_logged=1
  command -v node >/dev/null 2>&1 || return 0
  hook_logger=${hooks:-.githooks}/hook-log.mjs
  [ -f "$hook_logger" ] || return 0
  hook_log_status=$1
  hook_log_reason=${2:-${hook_reason:-}}
  hook_now=$(hook_now_ms)
  hook_dur=$((hook_now - ${hook_start_ms:-$hook_now}))
  [ "$hook_dur" -lt 0 ] && hook_dur=0
  set -- "$hook_logger" --append \
    --hook "${hook_name:-unknown}" \
    --branch "${hook_branch:-unknown}" \
    --cwd "${hook_cwd:-}" \
    --status "$hook_log_status" \
    --duration-ms "$hook_dur"
  if [ -n "${hook_lock_wait_ms:-}" ] && [ "$hook_lock_wait_ms" -gt 0 ] 2>/dev/null; then
    set -- "$@" --lock-wait-ms "$hook_lock_wait_ms"
  fi
  [ -n "${hook_install_ms:-}" ] && set -- "$@" --install-ms "$hook_install_ms"
  [ -n "$hook_log_reason" ] && set -- "$@" --reason "$hook_log_reason"
  [ -n "${hook_summary:-}" ] && [ -f "$hook_summary" ] && set -- "$@" --summary "$hook_summary"
  [ -n "${hook_output_file:-}" ] && [ -f "$hook_output_file" ] && set -- "$@" --output-file "$hook_output_file"
  for hook_suite_spec in ${hook_suites:-}; do
    set -- "$@" --suite "$hook_suite_spec"
  done
  node "$@" >/dev/null 2>&1 || true
}

hook_begin() {
  [ -n "${hook_start_ms:-}" ] || hook_init "$1"
  hook_name=$1
  hook_caller=$PPID
  hook_dir=
  hook_child=
  hook_group=
  hook_watch=
  hook_root=${TMPDIR:-/tmp}
  hook_root=${hook_root%/}/manor-hooks
  mkdir -p "$hook_root"
  hook_lock
  hook_fast_git
  hook_sweep
  trap hook_end 0
  trap 'hook_reason=interrupted; exit 1' 1 2 3 13 15
  hook_dir=$(mktemp -d "$hook_root/$hook_name.XXXXXX")
  echo $$ > "$hook_dir/pid"
  mkdir "$hook_dir/tmp"
  TMPDIR=$hook_dir/tmp
  export TMPDIR
}

# On macOS without Homebrew git, /usr/bin/git is an xcrun shim that resolves Xcode on
# every spawn. Putting the underlying git first on PATH avoids that overhead for every
# git call inside the hook and the test suites without altering the user's shell.
hook_fast_git() {
  if [ "$(command -v git 2>/dev/null || true)" = "/usr/bin/git" ] && [ -x /usr/bin/xcrun ]; then
    hook_real_git=$(/usr/bin/xcrun --find git 2>/dev/null || true)
    if [ -n "$hook_real_git" ] && [ -x "$hook_real_git" ]; then
      PATH=$(dirname "$hook_real_git"):$PATH
      export PATH
    fi
  fi
}

# A linked worktree hands the hook GIT_DIR, and agent shells often export GIT_EDITOR=false
# which overrides `-c core.editor=true` in rebase tests. Clear both before running tests.
hook_clean_git_env() {
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR \
    GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES \
    GIT_EDITOR GIT_SEQUENCE_EDITOR
}

# True once the process that started this hook is gone. Manor stops a git that takes
# too long, and the hook would otherwise wait or test on for nobody.
hook_caller_gone() {
  hook_parent=$(ps -o ppid= -p $$ 2>/dev/null | tr -d ' ') || return 1
  [ -n "$hook_parent" ] && [ "$hook_parent" != "$hook_caller" ]
}

hook_lock() {
  if ! command -v perl >/dev/null 2>&1; then
    echo "$hook_name: perl not found, so this run does not wait for other hook runs." >&2
    return 0
  fi
  hook_lock_file=$(cd "$(git rev-parse --git-common-dir)" && pwd)/manor-hook.lock
  hook_lock_wait=${MANOR_HOOK_LOCK_WAIT:-420}
  hook_waited=0
  hook_lock_start_ms=$(hook_now_ms)
  exec 9>>"$hook_lock_file"
  until perl -e 'use Fcntl qw(:flock); open(my $lock, ">&=", 9) or exit 2; exit(flock($lock, LOCK_EX | LOCK_NB) ? 0 : 1)'; do
    if [ "$hook_waited" -eq 0 ]; then
      echo "$hook_name: waiting for another hook run ($(cat "$hook_lock_file" 2>/dev/null))." >&2
    fi
    if hook_caller_gone; then
      hook_lock_wait_ms=$(($(hook_now_ms) - hook_lock_start_ms))
      hook_write_log fail caller-gone
      exit 1
    fi
    if [ "$hook_waited" -ge "$hook_lock_wait" ]; then
      echo "$hook_name: another hook run ($(cat "$hook_lock_file" 2>/dev/null)) still holds the lock after $hook_lock_wait seconds. Nothing was tested. Retry when it is done; do not bypass the hook." >&2
      hook_lock_wait_ms=$(($(hook_now_ms) - hook_lock_start_ms))
      hook_write_log fail lock-timeout
      exit 1
    fi
    sleep 2 9>&-
    hook_waited=$((hook_waited + 2))
  done
  if [ "$hook_waited" -gt 0 ]; then
    hook_lock_wait_ms=$(($(hook_now_ms) - hook_lock_start_ms))
  fi
  echo "$hook_name, pid $$, in $(pwd), since $(date '+%H:%M:%S')" > "$hook_lock_file"
}

# A run that was killed outright could not clean up. Its folder names a pid that is gone.
hook_sweep() {
  for hook_stale in "$hook_root"/*; do
    [ -d "$hook_stale" ] || continue
    hook_owner=$(cat "$hook_stale/pid" 2>/dev/null) || hook_owner=
    if [ -n "$hook_owner" ]; then
      if kill -0 "$hook_owner" 2>/dev/null; then continue; fi
    elif [ -z "$(find "$hook_stale" -maxdepth 0 -mmin +5 2>/dev/null)" ]; then
      continue
    fi
    rm -rf "$hook_stale"
  done
}

# The step gets its own process group, so the whole tree under it (pnpm, vitest, its
# workers, the servers the tests start) can be stopped with one signal. Descriptor 9
# is the lock: no child may inherit it, or a leftover child would keep the lock.
hook_run() {
  if command -v perl >/dev/null 2>&1; then
    perl -e 'setpgrp(0, 0); exec { $ARGV[0] } @ARGV; exit 127' "$@" 9>&- &
  else
    "$@" 9>&- &
  fi
  hook_child=$!
  hook_group=$hook_child
  ( while kill -0 "$hook_child" 2>/dev/null && kill -0 $$ 2>/dev/null && ! hook_caller_gone; do sleep 2; done
    kill -TERM -- "-$hook_child" 2>/dev/null || kill -TERM "$hook_child" 2>/dev/null || true
    if ! kill -0 $$ 2>/dev/null; then
      # This shell was killed outright: finish what its exit trap would have done.
      sleep 5
      kill -KILL -- "-$hook_child" 2>/dev/null || true
      rm -rf "$hook_dir"
    fi
  ) </dev/null >/dev/null 2>&1 9>&- &
  hook_watch=$!
  hook_status=0
  wait "$hook_child" || hook_status=$?
  hook_child=
  kill "$hook_watch" 2>/dev/null || true
  return "$hook_status"
}

hook_end() {
  hook_exit=$?
  trap '' 1 2 3 13 15
  if [ -n "$hook_watch" ]; then kill "$hook_watch" 2>/dev/null || true; fi
  if [ -n "$hook_child" ]; then
    # Stopped mid step. Ask the step to stop, and give it ten seconds to do so.
    kill -TERM -- "-$hook_child" 2>/dev/null || kill -TERM "$hook_child" 2>/dev/null || true
    ( sleep 10; kill -KILL -- "-$hook_child" 2>/dev/null ) </dev/null >/dev/null 2>&1 9>&- &
    hook_timer=$!
    wait "$hook_child" 2>/dev/null || true
    kill "$hook_timer" 2>/dev/null || true
  fi
  # Whatever a step left running in its group must not outlive the run.
  if [ -n "$hook_group" ]; then kill -KILL -- "-$hook_group" 2>/dev/null || true; fi
  if [ "${hook_logged:-0}" -eq 0 ] && [ -n "${hook_name:-}" ]; then
    if [ "$hook_exit" -eq 0 ]; then
      hook_write_log pass "${hook_reason:-}"
    else
      hook_write_log fail "${hook_reason:-}"
    fi
  fi
  if [ -n "$hook_dir" ]; then rm -rf "$hook_dir"; fi
}

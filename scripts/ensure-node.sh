#!/bin/bash
# Ensures Manor's pinned Node and pnpm toolchain is installed under
# `${MANOR_TOOLS_DIR:-$HOME/.manor/tools}/node/v<NODE_VERSION>` and linked at
# `current`. Works on a bare macOS PATH (`/usr/bin:/bin:/usr/sbin:/sbin`) with
# no preinstalled Node, pnpm, Homebrew, or third-party tools.
#
# Usage:
#   bash scripts/ensure-node.sh                 # install if missing, print status to stderr
#   bash scripts/ensure-node.sh --print-bin     # install if missing, print `<root>/current/bin` to stdout
#   bash scripts/ensure-node.sh --installed-bin # print installed bin dir if present, else exit 1 (no download)
#   bash scripts/ensure-node.sh --exec <cmd...> # install if missing, prepend bin to PATH, exec <cmd...>
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
conf="${MANOR_NODE_TOOLCHAIN_CONF:-${repo}/scripts/node-toolchain.conf}"

if [ ! -r "$conf" ]; then
  echo "manor-node: missing toolchain config at ${conf}" >&2
  exit 1
fi

NODE_VERSION=""
NODE_SHA256_DARWIN_ARM64=""
NODE_SHA256_DARWIN_X64=""
PNPM_VERSION=""
PNPM_SHA512=""

while IFS='=' read -r key value; do
  case "$key" in
    ''|'#'*) continue ;;
    NODE_VERSION) NODE_VERSION="$value" ;;
    NODE_SHA256_DARWIN_ARM64) NODE_SHA256_DARWIN_ARM64="$value" ;;
    NODE_SHA256_DARWIN_X64) NODE_SHA256_DARWIN_X64="$value" ;;
    PNPM_VERSION) PNPM_VERSION="$value" ;;
    PNPM_SHA512) PNPM_SHA512="$value" ;;
  esac
done < "$conf"

if [ -z "$NODE_VERSION" ] || [ -z "$PNPM_VERSION" ] || [ -z "$PNPM_SHA512" ]; then
  echo "manor-node: incomplete toolchain config at ${conf}" >&2
  exit 1
fi

mode="ensure"
if [ "$#" -gt 0 ]; then
  case "$1" in
    --print-bin)
      mode="print-bin"
      shift
      ;;
    --installed-bin)
      mode="installed-bin"
      shift
      ;;
    --exec)
      mode="exec"
      shift
      if [ "$#" -eq 0 ]; then
        echo "manor-node: --exec requires a command" >&2
        exit 1
      fi
      ;;
    *)
      echo "manor-node: unknown option: $1" >&2
      exit 1
      ;;
  esac
fi

os_name="$(/usr/bin/uname -s)"
raw_arch="$(/usr/bin/uname -m)"
if [ "$os_name" != "Darwin" ]; then
  echo "manor-node: unsupported platform ${os_name} (expected Darwin)" >&2
  exit 1
fi
case "$raw_arch" in
  arm64)
    arch="arm64"
    node_sha256="$NODE_SHA256_DARWIN_ARM64"
    ;;
  x86_64)
    arch="x64"
    node_sha256="$NODE_SHA256_DARWIN_X64"
    ;;
  *)
    echo "manor-node: unsupported architecture ${raw_arch}" >&2
    exit 1
    ;;
esac

if [ -z "$node_sha256" ]; then
  echo "manor-node: missing SHA-256 checksum for darwin-${arch} in ${conf}" >&2
  exit 1
fi

tools_dir="${MANOR_TOOLS_DIR:-${HOME}/.manor/tools}"
case "$tools_dir" in
  /*) ;;
  *) tools_dir="${PWD}/${tools_dir}" ;;
esac
node_root="${tools_dir}/node"
version_name="v${NODE_VERSION}"
version_dir="${node_root}/${version_name}"
current_link="${node_root}/current"
expected_marker="{\"node\":\"${NODE_VERSION}\",\"pnpm\":\"${PNPM_VERSION}\",\"arch\":\"${arch}\"}"

say() { printf '[manor-node] %s\n' "$*" >&2; }

is_version_ready() {
  local dir="$1"
  [ -x "${dir}/bin/node" ] && \
    [ -x "${dir}/bin/pnpm" ] && \
    [ -f "${dir}/.manor-toolchain.json" ] && \
    [ "$(/bin/cat "${dir}/.manor-toolchain.json" 2>/dev/null || true)" = "$expected_marker" ]
}

swap_current_link() {
  if [ -e "$current_link" ] && [ ! -L "$current_link" ]; then
    echo "manor-node: ${current_link} exists and is not a symlink; refusing to overwrite" >&2
    exit 1
  fi
  local existing=""
  if [ -L "$current_link" ]; then
    existing="$(/usr/bin/readlink "$current_link" 2>/dev/null || true)"
  fi
  if [ "$existing" != "$version_name" ]; then
    local tmp_link="${node_root}/.current.$$"
    /bin/rm -f "$tmp_link"
    /bin/ln -s "$version_name" "$tmp_link"
    /bin/mv -hf "$tmp_link" "$current_link"
  fi
}

check_tar_safe() {
  local archive="$1"
  local entries
  entries="$(/usr/bin/tar -tzf "$archive")"
  while IFS= read -r entry; do
    case "$entry" in
      /*|..|../*|*/../*|*/..)
        echo "manor-node: unsafe archive entry '${entry}' in ${archive}" >&2
        return 1
        ;;
    esac
  done <<< "$entries"
}

if [ "$mode" = "installed-bin" ]; then
  if is_version_ready "$version_dir"; then
    swap_current_link
    printf '%s\n' "${current_link}/bin"
    exit 0
  fi
  if [ -x "${current_link}/bin/node" ] && [ -x "${current_link}/bin/pnpm" ]; then
    printf '%s\n' "${current_link}/bin"
    exit 0
  fi
  exit 1
fi

_cleanup_lock_dir=""
_cleanup_staging=""
_cleanup_lock_held=0

cleanup_install() {
  if [ -n "$_cleanup_staging" ] && [ -e "$_cleanup_staging" ]; then
    /bin/rm -rf "$_cleanup_staging"
  fi
  if [ "$_cleanup_lock_held" -eq 1 ] && [ -n "$_cleanup_lock_dir" ]; then
    /bin/rm -rf "$_cleanup_lock_dir"
    _cleanup_lock_held=0
  fi
}

install_toolchain() {
  /bin/mkdir -p "$node_root"
  _cleanup_lock_dir="${node_root}/.install.lock"
  _cleanup_staging=""
  _cleanup_lock_held=0
  trap cleanup_install EXIT

  # Serialize concurrent installs across LaunchAgents and CLI scripts.
  local waited=0
  while ! /bin/mkdir "$_cleanup_lock_dir" 2>/dev/null; do
    local holder_pid=""
    if [ -f "${_cleanup_lock_dir}/pid" ]; then
      holder_pid="$(/bin/cat "${_cleanup_lock_dir}/pid" 2>/dev/null || true)"
    fi
    if [ -n "$holder_pid" ] && ! /bin/kill -0 "$holder_pid" 2>/dev/null; then
      /bin/rm -rf "$_cleanup_lock_dir"
      continue
    fi
    if [ "$waited" -ge 180 ]; then
      echo "manor-node: timed out waiting for install lock at ${_cleanup_lock_dir}" >&2
      exit 1
    fi
    /bin/sleep 0.5
    waited=$((waited + 1))
  done
  _cleanup_lock_held=1
  printf '%s\n' "$$" > "${_cleanup_lock_dir}/pid"

  if is_version_ready "$version_dir"; then
    swap_current_link
    cleanup_install
    trap - EXIT
    return 0
  fi

  _cleanup_staging="${node_root}/.staging-${version_name}.$$"
  local staging="$_cleanup_staging"
  local node_archive="${staging}/node.tar.gz"
  local pnpm_archive="${staging}/pnpm.tgz"
  local root_stage="${staging}/root"
  /bin/mkdir -p "$root_stage"

  local node_dist_base="${MANOR_NODE_DIST_URL:-https://nodejs.org/dist}"
  local npm_registry_base="${MANOR_NPM_REGISTRY_URL:-https://registry.npmjs.org}"
  local node_url="${node_dist_base%/}/v${NODE_VERSION}/node-v${NODE_VERSION}-darwin-${arch}.tar.gz"
  local pnpm_url="${npm_registry_base%/}/pnpm/-/pnpm-${PNPM_VERSION}.tgz"

  say "downloading Node v${NODE_VERSION} (darwin-${arch})"
  /usr/bin/curl -fsSL --retry 2 --connect-timeout 15 "$node_url" -o "$node_archive"

  local got_node_sha256
  got_node_sha256="$(/usr/bin/shasum -a 256 "$node_archive" | /usr/bin/awk '{print $1}')"
  if [ "$got_node_sha256" != "$node_sha256" ]; then
    echo "manor-node: Node SHA-256 mismatch (expected ${node_sha256}, got ${got_node_sha256})" >&2
    exit 1
  fi

  check_tar_safe "$node_archive"
  /usr/bin/tar -xzf "$node_archive" -C "$root_stage" --strip-components=1

  say "downloading pnpm ${PNPM_VERSION}"
  /usr/bin/curl -fsSL --retry 2 --connect-timeout 15 "$pnpm_url" -o "$pnpm_archive"

  local got_pnpm_sha512
  got_pnpm_sha512="$(/usr/bin/openssl dgst -sha512 -binary "$pnpm_archive" | /usr/bin/openssl base64 -A)"
  if [ "$got_pnpm_sha512" != "$PNPM_SHA512" ]; then
    echo "manor-node: pnpm SHA-512 integrity mismatch (expected ${PNPM_SHA512}, got ${got_pnpm_sha512})" >&2
    exit 1
  fi

  check_tar_safe "$pnpm_archive"
  /bin/mkdir -p "${root_stage}/lib/node_modules/pnpm"
  /usr/bin/tar -xzf "$pnpm_archive" -C "${root_stage}/lib/node_modules/pnpm" --strip-components=1

  # Self-contained shims that always execute Manor's sibling node binary and put it first on PATH,
  # even if invoked directly from launchd or a shell whose PATH puts another Node first.
  /bin/cat > "${root_stage}/bin/pnpm" <<'SHIM'
#!/bin/sh
set -eu
bin_dir="$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd -P)"
export PATH="${bin_dir}:${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"
exec "${bin_dir}/node" "${bin_dir}/../lib/node_modules/pnpm/bin/pnpm.cjs" "$@"
SHIM
  /bin/cat > "${root_stage}/bin/pnpx" <<'SHIM'
#!/bin/sh
set -eu
bin_dir="$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd -P)"
export PATH="${bin_dir}:${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"
exec "${bin_dir}/node" "${bin_dir}/../lib/node_modules/pnpm/bin/pnpx.cjs" "$@"
SHIM
  /bin/chmod 0755 "${root_stage}/bin/pnpm" "${root_stage}/bin/pnpx"

  local got_node_ver got_pnpm_ver
  got_node_ver="$("${root_stage}/bin/node" -v)"
  if [ "$got_node_ver" != "v${NODE_VERSION}" ]; then
    echo "manor-node: unexpected node version '${got_node_ver}' (expected v${NODE_VERSION})" >&2
    exit 1
  fi
  "${root_stage}/bin/node" --no-warnings -e "require('node:sqlite')" >/dev/null
  got_pnpm_ver="$(cd "$root_stage" && "${root_stage}/bin/pnpm" -v)"
  if [ "$got_pnpm_ver" != "$PNPM_VERSION" ]; then
    echo "manor-node: unexpected pnpm version '${got_pnpm_ver}' (expected ${PNPM_VERSION})" >&2
    exit 1
  fi

  printf '%s' "$expected_marker" > "${root_stage}/.manor-toolchain.json"

  if [ -e "$version_dir" ]; then
    local replaced="${node_root}/.replaced-${version_name}.$$"
    /bin/mv "$version_dir" "$replaced"
    /bin/mv "$root_stage" "$version_dir"
    /bin/rm -rf "$replaced"
  else
    /bin/mv "$root_stage" "$version_dir"
  fi
  swap_current_link
  cleanup_install
  trap - EXIT
  say "installed Node v${NODE_VERSION} + pnpm ${PNPM_VERSION} at ${version_dir}"
}

if is_version_ready "$version_dir"; then
  swap_current_link
else
  install_toolchain
fi

bin_dir="${current_link}/bin"
case "$mode" in
  ensure)
    say "ready at ${bin_dir} (Node v${NODE_VERSION}, pnpm ${PNPM_VERSION})"
    ;;
  print-bin)
    printf '%s\n' "$bin_dir"
    ;;
  exec)
    export MANOR_NODE_BIN="$bin_dir"
    export PATH="${bin_dir}:${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"
    exec "$@"
    ;;
esac

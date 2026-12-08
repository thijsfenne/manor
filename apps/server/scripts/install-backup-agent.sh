#!/bin/bash
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
plist="$HOME/Library/LaunchAgents/com.thijsfenne.manor-backup.plist"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --plist)
      if [ "$#" -lt 2 ]; then
        echo "install-backup-agent: --plist requires a path" >&2
        exit 1
      fi
      plist="$2"
      shift
      ;;
    --) ;;
    *)
      echo "install-backup-agent: unknown option: $1" >&2
      exit 1
      ;;
  esac
  shift
done

manor_node_bin="$(bash "${repo}/scripts/ensure-node.sh" --print-bin)"
pnpm_bin="${manor_node_bin}/pnpm"
# launchd PATH is /usr/bin:/bin. Keep Manor's own pinned Node and pnpm first.
launch_path="${manor_node_bin}:/usr/bin:/bin:/usr/sbin:/sbin"
mkdir -p "$(dirname "$plist")"
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.thijsfenne.manor-backup</string>
  <key>WorkingDirectory</key>
  <string>${repo}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${launch_path}</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
    <string>${pnpm_bin}</string>
    <string>--filter</string>
    <string>@manor/server</string>
    <string>backup:sqlite</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>4</integer>
    <key>Minute</key>
    <integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${HOME}/.manor/backups/backup.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/.manor/backups/backup.log</string>
</dict>
</plist>
EOF
mkdir -p "$HOME/.manor/backups"
echo "Wrote ${plist}"
echo "Load it with: launchctl bootstrap gui/\$(id -u) ${plist}"

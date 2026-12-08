#!/bin/bash
# Writes the launch agent that keeps the stable Manor server on 43179. Defaults to
# the built server (`stable-serve.sh`, single node process via exec); pass `--source`
# to roll back to running from TypeScript source (`tsx`). The web and server builds
# happen in `stable-restart.sh`, where a failure leaves the running server alone.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
mode="built"
plist="$HOME/Library/LaunchAgents/com.thijsfenne.manor.plist"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --built) mode="built" ;;
    --source) mode="source" ;;
    --plist)
      if [ "$#" -lt 2 ]; then
        echo "install-stable-agent: --plist requires a path" >&2
        exit 1
      fi
      plist="$2"
      shift
      ;;
    --) ;;
    *)
      echo "install-stable-agent: unknown option: $1 (use --built or --source)" >&2
      exit 1
      ;;
  esac
  shift
done

node_dir="$(dirname "$(command -v node)")"
# launchd PATH is /usr/bin:/bin. Keep the active node dir first for node/pnpm and CLIs.
launch_path="${node_dir}:${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

if [ "$mode" = "source" ]; then
  pnpm_bin="$(command -v pnpm)"
  program_args=$(cat <<ARGS
    <string>${pnpm_bin}</string>
    <string>stable:serve:source</string>
ARGS
)
else
  program_args=$(cat <<ARGS
    <string>/bin/bash</string>
    <string>${repo}/apps/server/scripts/stable-serve.sh</string>
ARGS
)
fi

mkdir -p "$(dirname "$plist")" "$HOME/Library/Logs"
cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.thijsfenne.manor</string>
  <key>WorkingDirectory</key>
  <string>${repo}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${launch_path}</string>
    <key>MANOR_ROUTINES</key>
    <string>on</string>
  </dict>
  <key>ProgramArguments</key>
  <array>
${program_args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${HOME}/Library/Logs/manor.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/Library/Logs/manor.err.log</string>
</dict>
</plist>
EOF
echo "Wrote ${plist} (${mode} server)"
echo "Load it with: pnpm stable:restart"

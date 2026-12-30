# Shared by install.sh and update.sh (Fedora). Sourced, not run directly.
# The caller sets ROOT (the app folder) before sourcing this file.

SERVICE=mels-workshop
APP_USER=mels-workshop
UNIT_FILE=/etc/systemd/system/$SERVICE.service
NODE_MIN=24
NODE_DIR=/opt/$SERVICE-node   # only used when Fedora's own packages have no suitable Node.js

if [ -t 1 ]; then
  C_CYAN=$'\e[36m'; C_GREEN=$'\e[32m'; C_YELLOW=$'\e[33m'; C_RED=$'\e[31m'; C_OFF=$'\e[0m'
else
  C_CYAN=; C_GREEN=; C_YELLOW=; C_RED=; C_OFF=
fi
step() { printf '\n%s[%s/%s] %s%s\n' "$C_CYAN" "$1" "$TOTAL" "$2" "$C_OFF"; }
ok()   { printf '      %sOK: %s%s\n' "$C_GREEN" "$*" "$C_OFF"; }
info() { printf '      %s\n' "$*"; }
note() { printf '      %sNOTE: %s%s\n' "$C_YELLOW" "$*" "$C_OFF"; }
# update.sh defines on_fail to pass the message on to the app.
fail() {
  if declare -F on_fail >/dev/null; then on_fail "$1"; fi
  printf '\n%sPROBLEM: %s\n%s%s\n' "$C_RED" "$1" "${2:-Fix the problem above, then run the same command again. That is always safe.}" "$C_OFF" >&2
  exit 1
}

# The port from .env (default 8787).
app_port() {
  local p
  p=$(sed -n 's/^[[:space:]]*PORT[[:space:]]*=[[:space:]]*\([0-9]\{1,5\}\).*/\1/p' "$ROOT/.env" 2>/dev/null | tail -n 1)
  echo "${p:-8787}"
}

# True when this node binary is new enough and has a working built-in SQLite.
node_ok() {
  [ -x "$1" ] && "$1" -e "
    if (parseInt(process.versions.node) < $NODE_MIN) process.exit(1);
    new (require('node:sqlite').DatabaseSync)(':memory:').close();" >/dev/null 2>&1
}

# Prints the node to use. Fedora names them /usr/bin/node and /usr/bin/node-<major>.
find_node() {
  local n
  for n in /usr/bin/node /usr/bin/node-[0-9]* /usr/local/bin/node "$NODE_DIR/bin/node"; do
    if node_ok "$n"; then echo "$n"; return 0; fi
  done
  return 1
}

# Prints the npm that belongs to the given node, or any other npm.
find_npm() {
  local major dir n
  major=$("$1" -p 'parseInt(process.versions.node)')
  dir=$(dirname "$1")
  for n in "$dir/npm-$major" "$dir/npm" /usr/bin/npm; do
    if [ -x "$n" ]; then echo "$n"; return 0; fi
  done
  return 1
}

# Installs the npm packages, and makes the code readable for the service user.
install_packages() {
  local node=$1 npm
  npm=$(find_npm "$node") || return 1
  # --no-save: never touch package-lock.json, or the next "git pull" could refuse to run.
  (cd "$ROOT" && PATH="$(dirname "$node"):$PATH" "$npm" install --omit=dev --no-save --no-audit --no-fund) || return 1
  chmod go-w,a+rx "$ROOT"
  chmod -R go-w,a+rX "$ROOT/server" "$ROOT/public" "$ROOT/node_modules" "$ROOT/package.json"
  # These run as administrator (by hand, or from the update button): nobody else may change them.
  chmod -R go-w "$ROOT/scripts" "$ROOT/install.sh" "$ROOT/update.sh"
  if [ -d "$ROOT/.git" ]; then chmod -R go-w "$ROOT/.git"; fi
}

# The "Update now" button in Settings. The app may not change its own code, so it only leaves an empty file in data/;
# systemd sees the file and runs update.sh as root, which removes it and never reads it. See server/update.js.
UPDATER=$SERVICE-update
install_updater() {
  rm -rf -- "$ROOT/data/update-request"
  cat >"/etc/systemd/system/$UPDATER.service" <<UNIT || return 1
# Written by install.sh; changes here are overwritten the next time it runs.
[Unit]
Description=Update Mel's Workshop (asked for in the app)
StartLimitIntervalSec=10min
StartLimitBurst=5

[Service]
Type=oneshot
ExecStart=/bin/bash $ROOT/update.sh
Environment=HOME=/root GIT_TERMINAL_PROMPT=0 WORKSHOP_UPDATE_STATUS=/run/$UPDATER/status
RuntimeDirectory=$UPDATER
RuntimeDirectoryPreserve=yes
TimeoutStartSec=20min
UNIT
  cat >"/etc/systemd/system/$UPDATER.path" <<UNIT || return 1
# Written by install.sh; changes here are overwritten the next time it runs.
[Unit]
Description=Watch for an update request from Mel's Workshop

[Path]
PathExists=$ROOT/data/update-request

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload && systemctl enable "$UPDATER.path" && systemctl restart "$UPDATER.path"
}

# The server answering is not enough: one broken screen file would leave no "Update now" button to fix it with.
# Only a clear "broken" (exit 3) counts; a check that could not run must not stop updates for good.
app_is_whole() {
  local node code=0
  [ -f "$ROOT/scripts/health-check.mjs" ] || return 0 # an older version, after going back
  node=$(find_node) || return 0
  timeout 120 "$node" --experimental-vm-modules --no-warnings "$ROOT/scripts/health-check.mjs" "http://127.0.0.1:$1" >&2 || code=$?
  [ "$code" -ne 3 ]
}

# Restarts the service, waits until the app itself answers, then checks that all of it is there.
restart_app() {
  local port i
  port=$(app_port)
  systemctl restart "$SERVICE" || return 1
  for ((i = 0; i < 30; i++)); do
    sleep 1
    # is-active too: something else on the port must not count as the app.
    if systemctl is-active --quiet "$SERVICE" &&
       curl -fsS -m 3 -o /dev/null "http://127.0.0.1:$port/api/status" 2>/dev/null; then
      app_is_whole "$port"
      return
    fi
  done
  return 1
}
show_log() {
  printf '\nThe last messages from the app:\n' >&2
  journalctl -u "$SERVICE" -n 20 --no-pager -o cat >&2 || true
}

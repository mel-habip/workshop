#!/usr/bin/env bash
# Runs on the laptop, as root. Sets up (or with --undo removes) read-only access for Claude. The one thing the account
# can send is a new playbook for the paper trading bot, as a text file into data/playbook-inbox (docs/laptop-access.md).
# Usually started by scripts/apollo-setup.ps1 from the other computer. Safe to run again.
#   sudo bash setup.sh PUBLIC_KEY_FILE
#   sudo bash setup.sh --undo
set -euo pipefail
[ "$EUID" -eq 0 ] || { echo 'Run this with sudo.' >&2; exit 1; }

USER_NAME=workshop-reader
APP_USER=mels-workshop
APP=/opt/mels-workshop
HOME_DIR=/home/$USER_NAME
LIB=/usr/local/libexec/workshop-read
SOCKET_UNIT=/etc/systemd/system/workshop-read.socket
SERVICE_UNIT=/etc/systemd/system/workshop-read@.service
MARK='Claude read-only access'   # account comment: only an account we made is ever changed or removed

ours() { [ "$(getent passwd "$USER_NAME" | cut -d: -f5)" = "$MARK" ]; }
if id "$USER_NAME" >/dev/null 2>&1 && ! ours; then
  echo "An account called $USER_NAME already exists and was not made by this script. Stopping." >&2
  exit 1
fi

if [ "${1:-}" = --undo ]; then
  systemctl disable --now workshop-read.socket 2>/dev/null || true
  rm -f "$SOCKET_UNIT" "$SERVICE_UNIT"
  systemctl daemon-reload
  rm -rf "$LIB"
  if id "$USER_NAME" >/dev/null 2>&1; then
    pkill -KILL -u "$USER_NAME" 2>/dev/null || true
    sleep 1
    userdel "$USER_NAME"
  fi
  rm -f "/var/spool/mail/$USER_NAME"
  rm -rf "$HOME_DIR"
  echo 'Removed: the workshop-reader account, its key, the export service and its programs.'
  exit 0
fi

SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
KEY_FILE=${1:?Give the public key file, or --undo}
KEY=$(tr -d '\r' <"$KEY_FILE" | head -n 1)
[[ $KEY =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9._@-]+)?$ ]] || { echo 'That is not an ed25519 public key.' >&2; exit 1; }
[ -d "$APP/data" ] && id "$APP_USER" >/dev/null 2>&1 || { echo "The app is not installed in $APP." >&2; exit 1; }
NODE=$(systemctl show mels-workshop -p ExecStart | sed -n 's/.*path=\([^ ;]*\).*/\1/p')
[ -x "$NODE" ] || { echo 'Could not find the Node.js the app uses.' >&2; exit 1; }
command -v tar >/dev/null || { echo 'tar is missing.' >&2; exit 1; }
# If sign-in is limited to named users, stop: changing that would risk your own sign-in.
if sshd -T 2>/dev/null | grep -Eiq '^(allowusers|allowgroups) '; then
  echo 'This laptop limits SSH sign-in to named users or groups (AllowUsers/AllowGroups). Nothing was changed.' >&2
  exit 1
fi

# 1. The account: no password, no extra groups, a home folder it cannot write to.
id "$USER_NAME" >/dev/null 2>&1 || useradd --user-group --create-home --skel /dev/null --home-dir "$HOME_DIR" \
  --shell /bin/bash --comment "$MARK" "$USER_NAME"
usermod -p '*' "$USER_NAME"
rm -f "/var/spool/mail/$USER_NAME"   # the only file it would otherwise own
install -d -o root -g root -m 755 "$HOME_DIR" "$HOME_DIR/.ssh"

# 2. The two programs, owned by root.
install -d -o root -g root -m 755 "$LIB"
install -o root -g root -m 644 "$SRC/client.mjs" "$SRC/export.mjs" "$LIB/"

# 3. Its key, which can only ever run the client above (no shell, no tunnels, no terminal).
printf 'restrict,command="%s %s/client.mjs" %s\n' "$NODE" "$LIB" "$KEY" >"$HOME_DIR/.ssh/authorized_keys"
chmod 644 "$HOME_DIR/.ssh/authorized_keys"

# 4. The export service: started only when asked, gone when done.
cat >"$SOCKET_UNIT" <<UNIT
[Unit]
Description=Read-only export of Mel's Workshop (socket)

[Socket]
ListenStream=/run/workshop-read.sock
SocketUser=root
SocketGroup=$USER_NAME
SocketMode=0660
Accept=yes
MaxConnections=2

[Install]
WantedBy=sockets.target
UNIT
cat >"$SERVICE_UNIT" <<UNIT
[Unit]
Description=Read-only export of Mel's Workshop
CollectMode=inactive-or-failed

[Service]
User=$APP_USER
SupplementaryGroups=systemd-journal
ExecStart=$NODE $LIB/export.mjs
StandardInput=socket
StandardOutput=socket
StandardError=journal
Environment=WORKSHOP_DIR=$APP
# The database needs its folder writable even for reading; the program only opens it read-only.
ProtectSystem=strict
ReadWritePaths=$APP/data
InaccessiblePaths=-$APP/.env -$APP/data/secrets.json
ProtectHome=yes
PrivateTmp=yes
PrivateNetwork=yes
NoNewPrivileges=yes
Nice=10
MemoryMax=512M
RuntimeMaxSec=300
UNIT
chmod 644 "$SOCKET_UNIT" "$SERVICE_UNIT"
command -v restorecon >/dev/null && restorecon -RF "$HOME_DIR" "$LIB" "$SOCKET_UNIT" "$SERVICE_UNIT"
systemctl daemon-reload
systemctl enable workshop-read.socket
systemctl restart workshop-read.socket

# 5. Check it, as the new account.
cd /
FAILED=0
check() { # description, then a command that must succeed
  local what=$1
  shift
  if "$@" >/dev/null 2>&1; then echo "  OK    $what"; else echo "  FAIL  $what"; FAILED=1; fi
}
as() { runuser -u "$USER_NAME" -- "$@"; }
not() { ! "$@"; }
echo
echo 'Checks:'
check 'belongs to no other group' test "$(id -nG "$USER_NAME")" = "$USER_NAME"
check 'has no sudo' not grep -q 'may run' <<<"$(LC_ALL=C sudo -l -U "$USER_NAME")"
for f in "$APP/.env" "$APP/data/workshop.db" "$APP/data/secrets.json"; do
  check "cannot open $f itself" not as test -r "$f"
done
writable=$(as find / -xdev \( -path /proc -o -path /tmp -o -path /var/tmp -o -path /dev \) -prune -o \
  \( -type f -o -type d \) -writable -print 2>/dev/null || true)
check 'owns or can write nothing outside the shared temporary folders' test -z "$writable"
[ -z "$writable" ] || printf '%s\n' "$writable" | head -n 10
check 'can ask the export service for status' grep -q '== version' <<<"$(as env SSH_ORIGINAL_COMMAND=status "$NODE" "$LIB/client.mjs")"
check 'can get the logs' test -n "$(as env 'SSH_ORIGINAL_COMMAND=logs 2' "$NODE" "$LIB/client.mjs")"
check 'can get the data' bash -c "runuser -u $USER_NAME -- env SSH_ORIGINAL_COMMAND=data $NODE $LIB/client.mjs | tar -tzf - | grep -qx workshop.db"
check 'refuses a playbook that is not one' grep -q '^Refused' <<<"$(echo nonsense | as env SSH_ORIGINAL_COMMAND=playbook "$NODE" "$LIB/client.mjs")"
check 'the app is still running' systemctl is-active --quiet mels-workshop
if [ "$FAILED" = 0 ]; then
  echo; echo 'All set.'
else
  echo; echo 'Something failed above. Run the same script with the undo option to remove everything.'
  exit 1
fi

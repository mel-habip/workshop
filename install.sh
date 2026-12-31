#!/usr/bin/env bash
# Mel's Workshop - installer for Fedora Linux. Works over SSH or on the laptop's own text console.
# Run it with:  sudo bash install.sh      Safe to run again at any time; it never touches your data.
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
if [ "$EUID" -ne 0 ]; then
  echo 'Asking for administrator permission (your Fedora password)...'
  exec sudo bash "$ROOT/install.sh" "$@"
fi
TOTAL=7
# shellcheck source=scripts/fedora-common.sh
. "$ROOT/scripts/fedora-common.sh" || exit 1
cd "$ROOT" || exit 1

install_node_from_nodejs_org() {
  local arch base line sum file tmp
  case $(uname -m) in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) return 1 ;;
  esac
  base=https://nodejs.org/dist/latest-v$NODE_MIN.x
  line=$(curl -fsSL "$base/SHASUMS256.txt" | grep "linux-$arch\.tar\.gz\$") || return 1
  read -r sum file <<<"$line"
  tmp=$(mktemp -d) || return 1
  if curl -fL --progress-bar -o "$tmp/$file" "$base/$file" &&
     (cd "$tmp" && echo "$sum  $file" | sha256sum --check --quiet) &&
     rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR" &&
     tar -xzf "$tmp/$file" -C "$NODE_DIR" --strip-components=1 --no-same-owner; then
    rm -rf "$tmp"
    relabel "$NODE_DIR"
    return 0
  fi
  rm -rf "$tmp"
  return 1
}

# Gives files the SELinux labels that belong to where they are now (matters after a "mv").
relabel() { if command -v restorecon >/dev/null; then restorecon -RF "$1" || true; fi; }

save_api_key() {  # rewrites .env with the key; the key never appears on a command line
  local key=$1 tmp line done=0
  tmp=$(mktemp "$ROOT/.env.XXXXXX") || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    if [[ $line =~ ^[[:space:]]*ANTHROPIC_API_KEY[[:space:]]*= ]]; then
      if [ $done -eq 0 ]; then printf 'ANTHROPIC_API_KEY=%s\n' "$key"; done=1; fi
    else
      printf '%s\n' "$line"
    fi
  done <"$ROOT/.env" >"$tmp" || { rm -f "$tmp"; return 1; }
  if [ $done -eq 0 ]; then printf 'ANTHROPIC_API_KEY=%s\n' "$key" >>"$tmp" || { rm -f "$tmp"; return 1; }; fi
  mv -f "$tmp" "$ROOT/.env"
}

# Prints one value from "tailscale status": state or dns.
ts_get() {
  tailscale status --json 2>/dev/null | "$NODE" -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      try {
        const j = JSON.parse(s);
        console.log(process.argv[1] === "dns" ? (j.Self?.DNSName || "").replace(/\.$/, "") : j.BackendState);
      } catch { console.log(""); }
    });' "$1"
}

echo "${C_CYAN}=== Mel's Workshop installer (Fedora) ===${C_OFF}"
echo 'This sets everything up. It may take several minutes.'

# ---- Is this a place we can install to? ----
command -v dnf >/dev/null && command -v systemctl >/dev/null ||
  fail 'This installer is for Fedora Linux (it needs dnf and systemd).'
[ ! -e /run/ostree-booted ] ||
  fail 'This is an "atomic" edition of Fedora, which installs software differently. Use Fedora Server or another regular edition.'
case $ROOT/ in
  /home/* | /var/home/* | /root/* | /tmp/* | /var/tmp/* | /run/*)
    # Home folders are private (and restricted by SELinux), so a background service cannot run from there.
    fail "The app folder is in $ROOT, where a background service cannot use it." \
         "Move it and start again:
  sudo mv '$ROOT' /opt/mels-workshop
  cd /opt/mels-workshop
  sudo bash install.sh" ;;
esac
[[ $ROOT =~ ^[A-Za-z0-9._/-]+$ ]] ||
  fail "The folder name has spaces or special characters: $ROOT" 'Move it to /opt/mels-workshop and run the installer there.'

# ---- 1. Node.js ----
step 1 'Checking Node.js (the engine the app runs on)'
if ! NODE=$(find_node) || ! find_npm "$NODE" >/dev/null; then
  info "Installing Node.js $NODE_MIN from Fedora (this can take a few minutes)..."
  dnf install -y "nodejs$NODE_MIN" "nodejs$NODE_MIN-npm" || dnf install -y nodejs npm || true
  if ! NODE=$(find_node) || ! find_npm "$NODE" >/dev/null; then
    info 'Fedora did not provide a suitable version. Getting it from nodejs.org instead...'
    command -v tar >/dev/null && command -v gzip >/dev/null || dnf install -y tar gzip
    install_node_from_nodejs_org || fail "Could not install Node.js $NODE_MIN. Check that the laptop is connected to the internet."
    NODE=$(find_node) || fail 'Node.js was installed but does not run on this laptop.'
  fi
fi
ok "Node.js $("$NODE" -v) at $NODE"

# ---- 2. npm packages ----
step 2 'Installing the app files (npm install)'
install_packages "$NODE" || fail 'npm install failed. Check that the laptop is connected to the internet.'
ok 'App files installed'

# ---- 3. .env ----
step 3 'Setting up your settings file (.env)'
if [ -f .env ]; then
  ok '.env already exists (kept as is)'
else
  cp .env.example .env || fail 'Could not create .env. Is .env.example missing from the app folder?'
  ok 'Created .env'
fi
chmod 600 .env
if grep -Eq '^[[:space:]]*ANTHROPIC_API_KEY[[:space:]]*=[[:space:]]*[^[:space:]]' .env; then
  ok 'Anthropic API key is already set'
else
  info 'The AI features need an Anthropic API key. To make one: on another device, go to'
  info 'console.anthropic.com -> API keys -> Create key, then paste it below.'
  info 'You can press Enter to skip; everything else works without it.'
  key=
  read -rsp '      Paste your API key (nothing shows as you paste) and press Enter: ' key || true
  echo
  key=${key//[[:space:]]/}
  if [ -n "$key" ]; then
    save_api_key "$key" || fail 'Could not write the key to .env.'
    ok "API key saved (${#key} characters)"
    [[ $key == sk-ant-* ]] || note 'Anthropic keys normally start with sk-ant-. If the AI does not work, check the key (see LAUNCH.md).'
  else
    note 'Skipped. AI features are off until you run this installer again and add a key.'
  fi
  unset key
fi

# ---- 4. Service ----
step 4 'Making the app start by itself whenever the laptop turns on'
# The app runs as its own account with no login. It can write to data/ and nothing else in the folder.
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir "$ROOT/data" --shell /sbin/nologin "$APP_USER" ||
    fail "Could not create the $APP_USER account."
fi
mkdir -p data && chown -R "$APP_USER:$APP_USER" data && chmod 750 data &&
  chown "root:$APP_USER" .env && chmod 640 .env || fail 'Could not set the permissions on the data folder and .env.'
relabel "$ROOT"
runuser -u "$APP_USER" -- test -r "$ROOT/server/index.js" ||
  fail "The app's own account cannot read $ROOT." 'Move the folder to /opt/mels-workshop and run the installer there.'
cat >"$UNIT_FILE" <<UNIT || fail 'Could not write the startup service.'
# Written by install.sh; changes here are overwritten the next time it runs.
[Unit]
Description=Mel's Workshop web app
After=network.target
# Keep trying forever if it crashes.
StartLimitIntervalSec=0

[Service]
User=$APP_USER
WorkingDirectory=$ROOT
ExecStart=$NODE $ROOT/server/index.js
Restart=always
RestartSec=10
UMask=0027
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=full

[Install]
WantedBy=multi-user.target
UNIT
relabel "$UNIT_FILE"
systemctl daemon-reload && systemctl enable "$SERVICE" || fail 'Could not set up the startup service.'
info 'Starting the app and waiting for it to answer...'
if ! restart_app; then
  show_log
  fail 'The app did not answer within 30 seconds. The messages above should say why.'
fi
if install_updater; then
  relabel "/etc/systemd/system/$UPDATER.service"; relabel "/etc/systemd/system/$UPDATER.path"
  ok 'The "Update now" button in Settings works from now on'
else
  note 'The "Update now" button in Settings could not be set up. Updating with update.sh still works.'
fi
PORT=$(app_port)
ok "The app is running on this laptop (http://127.0.0.1:$PORT)"
if grep -qx crypt <<<"$(lsblk -rno TYPE 2>/dev/null)"; then
  note 'This laptop has an encrypted disk. If it asks for a passphrase when it turns on, the app'
  info '      can only start after someone types it. After a restart or power cut, that means you.'
fi

# ---- 5. Keep awake ----
step 5 'Keeping the laptop awake (also with the lid closed)'
mkdir -p /etc/systemd/logind.conf.d &&
cat >/etc/systemd/logind.conf.d/99-mels-workshop.conf <<'CONF' || fail 'Could not write the lid setting.'
# Written by Mel's Workshop install.sh: closing the lid does nothing, and the laptop never sleeps when idle.
[Login]
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleLidSwitchDocked=ignore
IdleAction=ignore
CONF
relabel /etc/systemd/logind.conf.d
# Second lock on the door: nothing else may put it to sleep either.
systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target suspend-then-hibernate.target ||
  fail 'Could not turn off sleep.'
# Reload, not restart: restarting logind can disturb people who are logged in.
systemctl reload systemd-logind 2>/dev/null || systemctl kill -s HUP systemd-logind || true
sleep 1
lid=$(busctl get-property org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager HandleLidSwitch 2>/dev/null)
if [[ $lid == *ignore* ]]; then
  ok 'Never sleeps, and closing the lid does nothing.'
else
  note 'The lid setting is saved but not active yet. Restart the laptop once before closing the lid.'
fi
info 'Keep the laptop plugged in: on battery it keeps running until the battery is empty.'

# ---- 6. Tailscale ----
step 6 'Setting up Tailscale (the private link from your phone)'
if ! command -v tailscale >/dev/null; then
  info 'Installing Tailscale...'
  curl -fsSL -o /etc/yum.repos.d/tailscale.repo https://pkgs.tailscale.com/stable/fedora/tailscale.repo ||
    { rm -f /etc/yum.repos.d/tailscale.repo; note 'Could not reach the Tailscale download site; trying Fedora'\''s own copy.'; }
  dnf install -y tailscale || fail 'Tailscale did not install. Check that the laptop is connected to the internet.'
fi
systemctl enable --now tailscaled || fail 'The Tailscale service did not start. "journalctl -u tailscaled -n 30" shows why.'
state=
for ((i = 0; i < 15; i++)); do  # it needs a moment after starting before it knows whether it is signed in
  state=$(ts_get state)
  case $state in Running | NeedsLogin | Stopped | NeedsMachineAuth) break ;; esac
  sleep 1
done
if [ "$state" != Running ]; then
  echo
  echo "${C_YELLOW}      Tailscale needs you to sign in. You do NOT need a browser on this laptop."
  echo '      A web address and a square QR code will appear below. Either scan the code with your'
  echo '      phone camera, or open the address on any phone or computer. Sign in there (free; Google'
  echo '      or Microsoft works) and approve this laptop. Use the same account on your phone later.'
  echo "      This window carries on by itself once you have done that (it waits up to 15 minutes).${C_OFF}"
  echo
  qr=()
  if [[ $(tailscale up --help 2>&1) == *--qr* ]]; then qr=(--qr); fi
  tailscale up "${qr[@]}" --timeout=15m || true
  for ((i = 0; i < 20; i++)); do
    state=$(ts_get state)
    [ "$state" = Running ] && break
    sleep 1
  done
  [ "$state" = Running ] || fail 'Tailscale is not signed in yet.' 'Run "sudo bash install.sh" again and finish the sign-in on your phone or computer.'
fi
ok 'Tailscale is connected'

info 'Publishing the app privately to your Tailscale network...'
info 'If a web address appears here, open it on your phone or computer and turn on what it asks for.'
# Not captured: when HTTPS is off, this prints a link and waits for it to be approved.
if ! timeout --foreground 10m tailscale serve --bg "$PORT"; then
  fail 'Tailscale could not publish the app. Usually HTTPS is not turned on for your Tailscale network yet.' \
       'On your phone or computer, open https://login.tailscale.com/admin/dns and turn on "MagicDNS" and
"HTTPS Certificates". Then run "sudo bash install.sh" again.'
fi
ok 'Published'

# ---- 7. Finish ----
step 7 'Checking your app address'
dns=$(ts_get dns)
[ -n "$dns" ] || fail 'Tailscale did not report a name for this laptop.' \
  'Turn on "MagicDNS" at https://login.tailscale.com/admin/dns, then run "sudo bash install.sh" again.'
info 'The first time can take a minute, while Tailscale fetches a security certificate...'
if curl -fsS -m 90 -o /dev/null "https://$dns/api/status"; then
  ok 'The address works'
else
  note 'The address did not answer from this laptop yet. Try it on your phone in a few minutes;'
  info '      if it does not open there either, run "sudo bash install.sh" again.'
fi
cat <<DONE

$C_GREEN=====================================================
  Your app address:  https://$dns
=====================================================$C_OFF

On your Android phone:
  1. Install the Tailscale app from the Play Store and sign in with the SAME account.
  2. Make sure Tailscale is switched on.
  3. Open the address above in Chrome.
  4. Chrome menu (three dots) -> "Add to Home screen" / "Install app".

Your data lives in $ROOT/data (copy that whole folder to back it up).
To update the app later:  Settings -> About -> Update now (or: cd $ROOT && sudo bash update.sh)
DONE

#!/usr/bin/env bash
# Optional. Sets up Interactive Brokers (IBKR) as a source of Toronto prices for the paper trading bot. Runs on the Fedora laptop, as root.
# It is never run by install.sh or update.sh, and the app works without it.
#   sudo bash scripts/ibkr-setup.sh           set up, or bring the gateway up to date (safe to run again)
#   sudo bash scripts/ibkr-setup.sh --login   the same, and ask for the paper username and password again
#   sudo bash scripts/ibkr-setup.sh --undo    remove all of it
#
# What it installs: IB Gateway, IBKR's own small program that holds the login and answers price questions on 127.0.0.1:4002; IBC
# (github.com/IbcAlpha/IBC), which types the login for it and restarts it; and Xvfb, a screen that exists only in memory, because the
# gateway insists on having one. All of it runs as its own user, which cannot read the app's data, and the app never sees the login.
#   Programs    /opt/mels-ibkr       owned by root
#   Login       /etc/mels-ibkr       readable by the user mels-ibkr only; outside the app folder, so in no backup and no export
#   Settings    /var/lib/mels-ibkr
# Where the settings come from: IBC 3.24.2's own config.ini and ibcstart.sh, and for the silent install and jts.ini the community
# project github.com/gnzsnz/ib-gateway-docker. Not tested yet: a real login, SELinux in enforcing mode, the weekly restart.
set -uo pipefail
if [ "$EUID" -ne 0 ]; then
  echo 'Asking for administrator permission (your Fedora password)...'
  exec sudo bash "${BASH_SOURCE[0]}" "$@"
fi
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
TOTAL=6
# shellcheck source=scripts/fedora-common.sh
. "$ROOT/scripts/fedora-common.sh" || exit 1

NAME=mels-ibkr
PROGRAMS=/opt/$NAME
ETC=/etc/$NAME
STATE=/var/lib/$NAME
CONFIG=$ETC/config.ini
GUARD=$ETC/port-guard.nft
UNIT=/etc/systemd/system/$NAME.service
MARK='IBKR price gateway'   # account comment: only an account we made is ever changed or removed
PORT=4002

# IBC: a fixed version, checked against the SHA-256 that GitHub shows for the release file (2026-12-30).
IBC_VERSION=3.24.2
IBC_URL=https://github.com/IbcAlpha/IBC/releases/download/$IBC_VERSION/IBCLinux-$IBC_VERSION.zip
IBC_SHA256=cc097ca1dfa75413a5fbe02e4743050af15f3308eb6a97c769b3cff9850c80c5
# The gateway: IBKR publishes no checksum for it, so what protects this download is HTTPS to IBKR's own server. The installer
# does not run as root either. It must be the "stable-standalone" kind: IBC cannot work with the one that updates itself.
GATEWAY_BASE=https://download2.interactivebrokers.com/installers/ibgateway/stable-standalone
GATEWAY_FILE=ibgateway-stable-standalone-linux-x64.sh

ours() { [ "$(getent passwd "$NAME" | cut -d: -f5)" = "$MARK" ]; }
get() { curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fL --retry 3 "$@"; }
relabel() { if command -v restorecon >/dev/null; then restorecon -RF "$@" || true; fi; }

if id "$NAME" >/dev/null 2>&1 && ! ours; then
  fail "An account called $NAME already exists and was not made by this script." 'Nothing was changed.'
fi

undo() {
  systemctl disable --now "$NAME.service" 2>/dev/null || true
  rm -f "$UNIT"
  systemctl daemon-reload
  systemctl reset-failed "$NAME.service" 2>/dev/null || true
  nft delete table inet mels_ibkr 2>/dev/null || true
  rm -rf "${PROGRAMS:?}" "${ETC:?}" "${STATE:?}"
  if id "$NAME" >/dev/null 2>&1; then userdel "$NAME"; fi
}

ASK_LOGIN=0
case ${1:-} in
  '') ;;
  --login) ASK_LOGIN=1 ;;
  --undo)
    undo
    echo 'Removed: the Interactive Brokers gateway, its saved login, its settings and its user.'
    echo 'The Fedora packages it needed (Xvfb, GTK and so on) stay, because other programs may use them.'
    echo 'The Canadian pot goes back to end-of-day prices by itself.'
    exit 0 ;;
  *) echo 'Usage: sudo bash scripts/ibkr-setup.sh [--login | --undo]' >&2; exit 2 ;;
esac

echo "${C_CYAN}=== Toronto prices from Interactive Brokers ===${C_OFF}"
echo 'This downloads about 350 MB and takes 5 to 10 minutes. You need your PAPER trading username and password.'

# ---- 1. Is this possible here? ----
step 1 'Checking the laptop'
command -v dnf >/dev/null && command -v systemctl >/dev/null || fail 'This script is for Fedora Linux (it needs dnf and systemd).'
[ "$(uname -m)" = x86_64 ] || fail 'IBKR offers its gateway only for Intel and AMD processors.' 'The Canadian pot keeps using end-of-day prices.'
free_mb() { df -Pm "$1" | awk 'NR == 2 { print $4 }'; }
[ "$(free_mb /opt)" -ge 2500 ] && [ "$(free_mb /var/tmp)" -ge 2500 ] || fail 'There must be at least 2.5 GB of free disk space.'
ram_mb=$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo)
if [ "$ram_mb" -lt 3500 ]; then
  note "This laptop has $ram_mb MB of memory. The gateway can use up to 1500 MB of it, so things may get slow (--undo removes it again)."
else
  ok "Enough disk space, and $ram_mb MB of memory"
fi

# ---- 2. Fedora packages ----
step 2 'Installing what the gateway needs from Fedora'
# The gateway brings its own Java. These are the libraries that Java and the login window (a small built-in browser) load.
# xvfb-run and xauth are named by file, so it does not matter in which package Fedora keeps them.
dnf install -y /usr/bin/xvfb-run /usr/bin/xauth xorg-x11-server-Xvfb nftables iproute unzip procps-ng findutils fontconfig dejavu-sans-fonts \
  gtk3 alsa-lib nss nspr atk at-spi2-atk at-spi2-core cups-libs dbus-libs pango cairo mesa-libgbm libdrm libxkbcommon \
  libX11 libXext libXrender libXtst libXi libXcomposite libXdamage libXfixes libXrandr libXcursor libXxf86vm libxcb ||
  fail 'Fedora could not install the packages. Check that the laptop is connected to the internet.'
NFT=$(command -v nft) && command -v xvfb-run >/dev/null || fail 'The packages were installed, but a program from them is missing.'
ok 'Packages installed'

# ---- 3. The user ----
if ! id "$NAME" >/dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir "$STATE" --shell /usr/sbin/nologin --comment "$MARK" "$NAME" || fail "Could not create the user $NAME."
fi
install -d -m 755 -o root -g root "$PROGRAMS" "$PROGRAMS/ibgateway" || fail "Could not create $PROGRAMS."
install -d -m 700 -o "$NAME" -g "$NAME" "$ETC" "$STATE" "$STATE/Jts" || fail 'Could not create the settings folders.'

# ---- 4. Programs ----
step 3 'Downloading IB Gateway and IBC'
WORK=$(mktemp -d /var/tmp/mels-ibkr.XXXXXX) || fail 'Could not create a temporary folder.'
trap 'rm -rf "$WORK"' EXIT
version=$(get -sS "$GATEWAY_BASE/version.json" | grep -o '"buildVersion" *: *"[^"]*"' | head -n 1 | sed 's/.*"\([^"]*\)"$/\1/')
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+[a-z]*$ ]] || fail "Could not find out which gateway version is current at IBKR."
target=$PROGRAMS/ibgateway/$version
if [ -e "$target/.complete" ]; then
  ok "IB Gateway $version is already installed"
else
  info "IB Gateway $version (about 350 MB)..."
  get --progress-bar -o "$WORK/$GATEWAY_FILE" "$GATEWAY_BASE/$GATEWAY_FILE" || fail 'The download from IBKR did not work. Try again later.'
  [ "$(head -c 2 "$WORK/$GATEWAY_FILE")" = '#!' ] && [ "$(stat -c %s "$WORK/$GATEWAY_FILE")" -gt 100000000 ] || fail 'What IBKR sent is not the installer that was expected.'
  info "SHA-256 of this download: $(sha256sum "$WORK/$GATEWAY_FILE" | cut -d' ' -f1)"
fi
if [ "$(cat "$PROGRAMS/ibc/.version" 2>/dev/null)" = "$IBC_VERSION" ]; then
  ok "IBC $IBC_VERSION is already installed"
else
  get -sS -o "$WORK/ibc.zip" "$IBC_URL" || fail 'The download of IBC from GitHub did not work. Try again later.'
  echo "$IBC_SHA256  $WORK/ibc.zip" | sha256sum --check --quiet || fail 'The IBC download is not the file this script was written for, so it was not used.'
  mkdir "$WORK/ibc" && unzip -q "$WORK/ibc.zip" -d "$WORK/ibc" && [ -f "$WORK/ibc/IBC.jar" ] && [ -f "$WORK/ibc/scripts/ibcstart.sh" ] || fail 'The IBC download could not be unpacked.'
  echo "$IBC_VERSION" >"$WORK/ibc/.version"
fi

step 4 'Installing them'
systemctl stop "$NAME.service" 2>/dev/null || true
if [ -d "$WORK/ibc" ]; then
  rm -rf "$PROGRAMS/ibc"
  cp -r "$WORK/ibc" "$PROGRAMS/ibc" || fail 'Could not install IBC.'
  chown -R root:root "$PROGRAMS/ibc"
  chmod -R u=rwX,go=rX "$PROGRAMS/ibc"
  ok "IBC $IBC_VERSION"
fi
if [ ! -e "$target/.complete" ]; then
  # The installer runs as the gateway's own user, which may write to this one folder for as long as that takes.
  rm -rf "$target"
  install -d -m 700 -o "$NAME" -g "$NAME" "$target" "$WORK/home" || fail "Could not create $target."
  chmod 711 "$WORK"
  chmod 644 "$WORK/$GATEWAY_FILE"
  (cd "$WORK/home" && setpriv --reuid "$NAME" --regid "$NAME" --clear-groups --no-new-privs \
    env -i HOME="$WORK/home" TMPDIR="$WORK/home" PATH=/usr/bin:/bin LANG=C.UTF-8 \
    bash "$WORK/$GATEWAY_FILE" -q -dir "$target") >"$WORK/install.log" 2>&1 || { tail -n 15 "$WORK/install.log" >&2; fail 'The IB Gateway installer did not finish.'; }
  [ -d "$target/jars" ] && [ -f "$target/ibgateway.vmoptions" ] && [ -f "$target/.install4j/i4jparams.conf" ] || fail 'The IB Gateway installer finished, but the program does not look as expected.'
  # IBC wants the normal starter out of the way and would do this itself, but it will not be allowed to write here.
  if [ -f "$target/ibgateway" ]; then mv "$target/ibgateway" "$target/ibgateway1"; fi
  # IBC looks up the Java that came along in this file.
  if [ -x "$target/jre/bin/java" ] && [ ! -s "$target/.install4j/pref_jre.cfg" ]; then echo "$target/jre" >"$target/.install4j/inst_jre.cfg"; fi
  chown -R root:root "$target"
  chmod -R u=rwX,go=rX "$target"
  touch "$target/.complete"
  for old in "$PROGRAMS"/ibgateway/*/; do
    [ "${old%/}" = "$target" ] || rm -rf "$old"
  done
  ok "IB Gateway $version"
fi
cat >"$PROGRAMS/run.sh" <<RUN || fail 'Could not write the start script.'
#!/usr/bin/env bash
# Written by scripts/ibkr-setup.sh. Started by the systemd service $NAME.
# xvfb-run gives the in-memory screen a random password, so no other program on the laptop can look at the login window.
exec xvfb-run -a -s '-screen 0 1024x768x24 -nolisten tcp' \\
  bash $PROGRAMS/ibc/scripts/ibcstart.sh $version --gateway --mode=paper --on2fatimeout=exit \\
  --tws-path=$PROGRAMS --tws-settings-path=$STATE/Jts --ibc-path=$PROGRAMS/ibc --ibc-ini=$CONFIG
RUN
chmod 755 "$PROGRAMS/run.sh"

# ---- 5. Login and settings ----
step 5 'Your paper login'
if [ -s "$CONFIG" ] && [ "$ASK_LOGIN" -eq 0 ]; then
  ok 'A login is already saved (run this with --login to change it)'
else
  info 'IBKR gives every account a second, separate username for PAPER (practice) trading. Use only that one here.'
  info 'You find it on the IBKR website: Settings -> Account Settings -> Paper Trading Account.'
  info 'A gateway cannot tell from the name which kind it is, so please look twice. Your real login must never be typed here.'
  user=; pass=; sure=
  read -rp '      Paper username: ' user || true
  user=${user//[[:space:]]/}
  [[ $user =~ ^[A-Za-z0-9._@-]{3,64}$ ]] || fail 'That does not look like an IBKR username.'
  read -rp '      Type PAPER to confirm that this is the practice login: ' sure || true
  [ "${sure^^}" = PAPER ] || fail 'Not confirmed.' 'Nothing was saved. Run the same command again when you have the paper username.'
  read -rsp '      Paper password (nothing shows as you type): ' pass || true
  echo
  [ -n "$pass" ] || fail 'The password was empty.'
  # The settings file is read by Java, which treats a backslash and everything outside plain English characters specially.
  if LC_ALL=C grep -q '[^ -~]' <<<"$pass"; then fail 'The password has a character that this program cannot store (accents, for example).' 'Choose a password with plain letters, digits and signs for the paper user, then run this again.'; fi
  [[ $pass != ' '* && $pass != *' ' ]] || fail 'The password starts or ends with a space, which this program cannot store.'
  tmp=$(mktemp "$ETC/.config.XXXXXX") || fail 'Could not save the login.'
  # printf is built into bash: the password never appears on a command line that others could see.
  {
    echo '# Written by scripts/ibkr-setup.sh for IBC. Holds the PAPER login. Readable by the user mels-ibkr only.'
    printf 'IbLoginId=%s\nIbPassword=%s\n' "$user" "${pass//\\/\\\\}"
    cat <<'INI'
TradingMode=paper
AcceptNonBrokerageAccountWarning=yes
ReadOnlyApi=yes
OverrideTwsApiPort=4002
AcceptIncomingConnectionAction=reject
ExistingSessionDetectedAction=secondary
AcceptBidAskLastSizeDisplayUpdateNotification=accept
AllowBlindTrading=no
DismissPasswordExpiryWarning=no
LoginDialogDisplayTimeout=180
ReloginAfterSecondFactorAuthenticationTimeout=no
ExitAfterSecondFactorAuthenticationTimeout=no
AutoRestartTime=05:00 AM
ColdRestartTime=07:05
CommandServerPort=0
MinimizeMainWindow=no
INI
  } >"$tmp" || { rm -f "$tmp"; fail 'Could not save the login.'; }
  unset pass
  chown "$NAME:$NAME" "$tmp" && chmod 600 "$tmp" && mv -f "$tmp" "$CONFIG" || fail 'Could not save the login.'
  ok "Saved in $CONFIG. Only the gateway can read it."
fi
# Notes on those settings:
#   ReadOnlyApi        the gateway refuses every order. A second lock: the app cannot send one in the first place.
#   ReadOnlyLogin      left out on purpose. IBC 3.24.2 says it is not supported by the gateway (LoginManager.java).
#   secondary          if the same user is logged in elsewhere, the gateway steps back and never throws that session out.
#   reject             connections from other computers are refused. This computer is always allowed.
#   Restart times      New York time (TZ in the service). Every day at 05:00 without a new login; Sundays at 07:05 with one, which
#                      IBKR requires once a week. Both are far from trading hours.
if [ ! -s "$STATE/Jts/jts.ini" ]; then
  cat >"$STATE/Jts/jts.ini" <<'JTS' || fail 'Could not write the gateway settings.'
[IBGateway]
WriteDebug=false
TrustedIPs=127.0.0.1
ApiOnly=true
[Logon]
Locale=en
TimeZone=America/New_York
displayedproxymsg=1
UseSSL=true
s3store=true
[Communication]
JTS
fi
chown -R "$NAME:$NAME" "$STATE"
chmod 600 "$STATE/Jts/jts.ini"

# ---- 6. The service ----
step 6 'Starting it'
# The gateway answers only this computer (its own setting), but it may still listen on every network. This rule drops anything that
# comes from outside, Tailscale included. It is a table of its own and does not change the firewall of Fedora.
cat >"$GUARD" <<NFT || fail 'Could not write the firewall rule.'
table inet mels_ibkr
delete table inet mels_ibkr
table inet mels_ibkr {
  chain input {
    type filter hook input priority filter - 5; policy accept;
    iifname != "lo" tcp dport $PORT drop
  }
}
NFT
chown root:root "$GUARD" && chmod 600 "$GUARD"
cat >"$UNIT" <<UNITFILE || fail 'Could not write the service file.'
# Written by scripts/ibkr-setup.sh; changes here are overwritten the next time it runs.
[Unit]
Description=Interactive Brokers price gateway for Mel's Workshop (paper login, read-only)
Wants=network-online.target
After=network-online.target
# At most 12 starts in 12 hours: a wrong password must not turn into hundreds of attempts at IBKR.
StartLimitIntervalSec=12h
StartLimitBurst=12

[Service]
User=$NAME
Group=$NAME
Environment=HOME=$STATE TZ=America/New_York
WorkingDirectory=$STATE
# "+" runs this one line as root. Without the rule the gateway does not start.
ExecStartPre=+$NFT -f $GUARD
ExecStart=/usr/bin/bash $PROGRAMS/run.sh
Restart=on-failure
RestartSec=5min
TimeoutStopSec=30
MemoryHigh=1300M
MemoryMax=1500M
TasksMax=400
CPUWeight=50
OOMScoreAdjust=500
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ReadWritePaths=$STATE
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectProc=invisible
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
InaccessiblePaths=-$ROOT/data -$ROOT/.env
# Not set on purpose: MemoryDenyWriteExecute (Java writes the code it runs).

[Install]
WantedBy=multi-user.target
UNITFILE
relabel "$PROGRAMS" "$ETC" "$STATE" "$UNIT"
systemctl daemon-reload
systemctl reset-failed "$NAME.service" 2>/dev/null || true
systemctl enable "$NAME.service" >/dev/null 2>&1 && systemctl restart "$NAME.service" ||
  { journalctl -u "$NAME" -n 20 --no-pager -o cat >&2; fail 'The gateway service does not start.'; }

info 'Waiting for the gateway to log in (up to 4 minutes)...'
up=0
for ((i = 0; i < 80; i++)); do
  sleep 3
  if ss -Hltn "sport = :$PORT" | grep -q .; then up=1; break; fi
  systemctl is-active --quiet "$NAME.service" || break
done
if [ $up -eq 0 ]; then
  printf '\nThe last messages from the gateway:\n' >&2
  journalctl -u "$NAME" -n 30 --no-pager -o cat >&2
  if command -v ausearch >/dev/null && ausearch -m avc -ts recent 2>/dev/null | grep -q "$NAME\|java\|xvfb\|Xvfb"; then
    note 'SELinux (a Fedora safety system) blocked something. To see what: sudo ausearch -m avc -ts recent'
  fi
  fail 'The gateway is not answering yet. A wrong username or password is the most likely reason.' \
       "To type the login again:   sudo bash $ROOT/scripts/ibkr-setup.sh --login
To see what it does:       sudo journalctl -u $NAME -f
To remove everything:      sudo bash $ROOT/scripts/ibkr-setup.sh --undo
The app itself is not affected: the Canadian pot stays on end-of-day prices."
fi
ok "The gateway answers on 127.0.0.1:$PORT"

echo
node=$(find_node) || fail 'Node.js was not found, so the prices could not be tried.' 'Run install.sh first.'
sleep 10
probe=$(cd / && setpriv --reuid "$APP_USER" --regid "$APP_USER" --clear-groups "$node" "$ROOT/scripts/ibkr-probe.mjs" --port "$PORT" 2>&1)
printf '%s\n' "$probe"
if grep -q 'real account' <<<"$probe"; then
  undo
  fail 'That was your REAL login, not the paper one. The gateway was stopped and the login was removed from this laptop.' \
       'Run this again with the paper username. To be safe, change the password of your real login at IBKR.'
fi

cat <<END

${C_GREEN}The gateway is installed and starts by itself with the laptop.${C_OFF}

What only you can do, on the IBKR website (it may take until the next day to work):
  1. Settings -> Account Settings -> Paper Trading Account: say Yes to sharing your real-time market data with the paper account.
     This matters if you have (or later buy) a Toronto data subscription; without one the prices are about 15 minutes late at best.
  2. If a message asks you to accept the market data agreements for the paper user, log in to the website once with the paper
     username and accept them.
Good to know:
  - While you are logged in to IBKR on your phone or computer, IBKR may stop the prices here. The Canadian pot then uses
    end-of-day prices and says so in the app (Trade -> Sources).
  - To try the prices again:  sudo -u $APP_USER $node $ROOT/scripts/ibkr-probe.mjs SHOP.TO RY.TO XIU.TO
    Best while the Toronto market is open (9:30 to 16:00).
  - To remove all of it:      sudo bash $ROOT/scripts/ibkr-setup.sh --undo
END

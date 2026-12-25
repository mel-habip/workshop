#!/usr/bin/env bash
# Mel's Workshop - updater for Fedora Linux. Run it with:  sudo bash update.sh
# The "Update now" button in Settings runs this too (see install_updater in scripts/fedora-common.sh).
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
if [ "$EUID" -ne 0 ]; then
  echo 'Asking for administrator permission (your Fedora password)...'
  exec sudo bash "$ROOT/update.sh" "$@"
fi
TOTAL=4
# shellcheck source=scripts/fedora-common.sh
. "$ROOT/scripts/fedora-common.sh" || exit 1

# Tells the app how it is going (only when started from the button). Line 1 = state, line 2 = message.
report() {
  local file=${WORKSHOP_UPDATE_STATUS:-}
  [ -n "$file" ] || return 0
  printf '%s\n%s\n' "$1" "${2:-}" >"$file.new" && chmod 644 "$file.new" && mv -f "$file.new" "$file"
}
on_fail() { report failed "$1"; }

# safe.directory: root may update a folder that another account downloaded.
repo() { git -c safe.directory="$ROOT" "$@"; }

# In a function so bash has read all of it before "git pull" replaces this file.
main() {
  local node before='' after=''
  cd "$ROOT" || exit 1
  report running
  # The button's request. Removed right away, or systemd would start this again and again.
  rm -rf -- "$ROOT/data/update-request" || fail 'The update request could not be cleared.'
  echo "${C_CYAN}=== Mel's Workshop updater (Fedora) ===${C_OFF}"
  [ -f "$UNIT_FILE" ] || fail 'The app is not installed yet.' 'Run "sudo bash install.sh" first.'

  step 1 'Getting the newest version'
  if [ ! -d .git ]; then
    [ -z "${WORKSHOP_UPDATE_STATUS:-}" ] || fail 'This folder was not downloaded with git, so it cannot update itself.'
    note 'This folder was not downloaded with git, so this step is skipped.'
  elif ! command -v git >/dev/null; then
    fail 'git is not installed.' 'Run "sudo dnf install -y git", then try again.'
  else
    before=$(repo rev-parse HEAD)
    repo pull --ff-only ||
      fail 'Could not get the new version (no internet, or files in this folder were changed). The app was not changed and is still running.'
    after=$(repo rev-parse HEAD)
  fi

  step 2 'Updating app files'
  node=$(find_node) || fail 'Node.js was not found.' 'Run "sudo bash install.sh" instead; it repairs the setup.'
  if ! install_packages "$node"; then
    go_back "$before" "$after"
    fail 'The app files could not be updated (npm install failed). Check the internet connection. The old version is still running.'
  fi

  step 3 'Restarting the app and checking that it answers'
  if ! restart_app; then
    show_log
    if go_back "$before" "$after" && install_packages "$node" && restart_app; then
      fail 'The new version did not start, so the previous one is running again. Nothing is lost.'
    fi
    fail 'The app did not answer. The messages above should say why.' 'If they do not help, run "sudo bash install.sh"; it repairs the setup.'
  fi
  ok 'It answers'

  step 4 'Done'
  if [ -n "$after" ] && [ "$before" = "$after" ]; then
    report done 'You already have the newest version.'
  else
    report done 'Updated.'
  fi
  printf '\n%sUpdate complete. The app is running.%s\n' "$C_GREEN" "$C_OFF"
}

# Back to the version from before this update. --keep leaves files changed by hand alone (and refuses if that is impossible).
go_back() {
  [ -n "$1" ] && [ "$1" != "$2" ] && repo reset --quiet --keep "$1"
}
main "$@"
exit

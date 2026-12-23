#!/usr/bin/env bash
# Mel's Workshop - updater for Fedora Linux. Run it with:  sudo bash update.sh
set -uo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
if [ "$EUID" -ne 0 ]; then
  echo 'Asking for administrator permission (your Fedora password)...'
  exec sudo bash "$ROOT/update.sh" "$@"
fi
TOTAL=4
# shellcheck source=scripts/fedora-common.sh
. "$ROOT/scripts/fedora-common.sh" || exit 1

# In a function so bash has read all of it before "git pull" replaces this file.
main() {
  local node
  cd "$ROOT" || exit 1
  echo "${C_CYAN}=== Mel's Workshop updater (Fedora) ===${C_OFF}"
  [ -f "$UNIT_FILE" ] || fail 'The app is not installed yet.' 'Run "sudo bash install.sh" first.'

  step 1 'Getting the newest version'
  if [ ! -d .git ]; then
    note 'This folder was not downloaded with git, so this step is skipped.'
  elif ! command -v git >/dev/null; then
    fail 'git is not installed.' 'Run "sudo dnf install -y git", then try again.'
  else
    # safe.directory: root may update a folder that another account downloaded.
    git -c safe.directory="$ROOT" pull --ff-only ||
      fail 'Could not get the new version (no internet, or files in this folder were changed). The app was not changed and is still running.'
  fi

  step 2 'Updating app files'
  node=$(find_node) || fail 'Node.js was not found.' 'Run "sudo bash install.sh" instead; it repairs the setup.'
  install_packages "$node" || fail 'npm install failed. Check the internet connection. The old version is still running.'

  step 3 'Restarting the app and checking that it answers'
  if ! restart_app; then
    show_log
    fail 'The app did not answer. The messages above should say why.' 'If they do not help, run "sudo bash install.sh"; it repairs the setup.'
  fi
  ok 'It answers'

  step 4 'Done'
  printf '\n%sUpdate complete. The app is running.%s\n' "$C_GREEN" "$C_OFF"
}
main "$@"
exit

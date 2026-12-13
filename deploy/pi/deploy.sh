#!/usr/bin/env bash
# From the dev laptop: stage the repo on the Pi and install it (asks for the Pi's sudo password).
set -euo pipefail
PI=${PI:-pisomkar@192.168.100.53}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
npm --prefix "$ROOT" run build -w teacher-ui
rsync -az --delete --exclude node_modules --exclude .git --exclude AGENTS.md --exclude client/src-tauri/target --exclude server/var "$ROOT/" "$PI:pisomky-src/"
ssh -t "$PI" 'sudo bash pisomky-src/deploy/pi/install-app.sh "$HOME/pisomky-src"'

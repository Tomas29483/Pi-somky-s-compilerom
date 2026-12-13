#!/usr/bin/env bash
# Runs the sandbox smoke test and the end-to-end test on the Pi, as the app user, with a
# throwaway teacher account whose random password never leaves this script. Run as root.
set -euo pipefail
cd /srv/pisomky/app/server
set -a; . /etc/pisomky/server.env; set +a
RUN="sudo -u pisomky -E HOME=/srv/pisomky /usr/local/bin/node"

echo "== sandbox smoke test"
$RUN test/sandbox-smoke.ts

echo "== end-to-end test"
TU=e2e-$(openssl rand -hex 4)
TP=$(openssl rand -base64 24)
printf '%s\n' "$TP" | $RUN src/cli.ts create-teacher "$TU" "E2E Test" >/dev/null
trap '$RUN src/cli.ts delete-teacher "$TU" >/dev/null' EXIT
NODE_EXTRA_CA_CERTS=/etc/pisomky/tls/server.crt TEACHER_USER=$TU TEACHER_PASS=$TP $RUN test/e2e.ts

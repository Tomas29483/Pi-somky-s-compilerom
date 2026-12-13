#!/usr/bin/env bash
# Install / update the server app from a staged copy. Run as root on the Pi:
#   sudo bash install-app.sh /home/pisomkar/pisomky-src
set -euo pipefail
SRC=${1:?staged source dir}
APP=/srv/pisomky/app
ETC=/etc/pisomky
EXAM_IP=192.168.10.10

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)"; exit 1; }

# TLS: self-signed certificate for the exam IP; the client pins its public key
if [[ ! -f $ETC/tls/server.key ]]; then
  install -d -o root -g pisomky -m 750 "$ETC/tls"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -subj "/CN=pisomky-server" -addext "subjectAltName=IP:$EXAM_IP" \
    -keyout "$ETC/tls/server.key" -out "$ETC/tls/server.crt"
  chown root:pisomky "$ETC/tls/server.key" "$ETC/tls/server.crt"
  chmod 640 "$ETC/tls/server.key"; chmod 644 "$ETC/tls/server.crt"
fi
echo "certificate SPKI sha256 (pin this in the client):"
openssl x509 -in "$ETC/tls/server.crt" -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64

# app files
rsync -a --delete --exclude node_modules --exclude .git "$SRC/" "$APP/"
chown -R pisomky:pisomky "$APP"
cd "$APP"
sudo -u pisomky -H env npm_config_cache=/srv/pisomky/.npm npm ci --omit=dev --no-audit --no-fund --workspace server --include-workspace-root

install -m 644 "$APP/deploy/pi/pisomky.service" /etc/systemd/system/pisomky.service
systemctl daemon-reload
systemctl enable pisomky.service
systemctl restart pisomky.service
sleep 3
systemctl --no-pager --lines=20 status pisomky.service || true

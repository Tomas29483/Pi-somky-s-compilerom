#!/usr/bin/env bash
# Install / update the server app from a staged copy. Run as root on the Pi:
#   sudo bash install-app.sh /home/pisomkar/pisomky-src
set -euo pipefail
SRC=${1:?staged source dir}
APP=/srv/pisomky/app
ETC=/etc/pisomky
EXAM_IP=192.168.10.10
MGMT_IF=wlan0          # internet-connected network: teacher side
TEACHER_PORT=8443       # teacher listener; the firewall redirects 443 on $MGMT_IF to it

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

# TLS for the teacher side (internet-side network): its own self-signed certificate, for the
# Wi-Fi address and the Pi's name. Not pinned anywhere, so it is remade when the address changes.
MGMT_IP=$(ip -4 -o addr show "$MGMT_IF" 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)
HOST=$(hostname)
if [[ ! -f $ETC/tls/teacher.key ]] || { [[ -n $MGMT_IP ]] && ! openssl x509 -in "$ETC/tls/teacher.crt" -noout -ext subjectAltName | grep -q "IP Address:$MGMT_IP\b"; }; then
  SAN="DNS:$HOST,DNS:$HOST.local,DNS:localhost,IP:127.0.0.1${MGMT_IP:+,IP:$MGMT_IP}"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -subj "/CN=$HOST teacher" -addext "subjectAltName=$SAN" \
    -keyout "$ETC/tls/teacher.key" -out "$ETC/tls/teacher.crt" 2>/dev/null
  chown root:pisomky "$ETC/tls/teacher.key" "$ETC/tls/teacher.crt"
  chmod 640 "$ETC/tls/teacher.key"; chmod 644 "$ETC/tls/teacher.crt"
  echo "new teacher-side certificate for $SAN"
fi
echo "teacher side: https://${MGMT_IP:-<wlan0 address>}/  (certificate SHA-256 fingerprint, compare in the browser:)"
openssl x509 -in "$ETC/tls/teacher.crt" -noout -fingerprint -sha256 | cut -d= -f2

# firewall: student side on the exam interface, teacher side on the internet side
MGMT_IF=$MGMT_IF TEACHER_PORT=$TEACHER_PORT bash "$SRC/deploy/pi/firewall.sh"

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

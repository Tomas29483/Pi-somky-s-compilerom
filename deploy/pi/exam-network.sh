#!/usr/bin/env bash
# Static address on the exam network: 192.168.10.10/24 on eth0, never a default route, no DNS
# from the exam router (it has no uplink). Run as root; safe to re-run.
set -euo pipefail
EXAM_IF=${EXAM_IF:-eth0}
EXAM_ADDR=${EXAM_ADDR:-192.168.10.10/24}
NAME=exam-lan

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)"; exit 1; }

# Reuse whatever wired profile NetworkManager made for the interface, or create one
UUID=$(nmcli -g UUID,TYPE,DEVICE con show | awk -F: -v d="$EXAM_IF" '$2=="802-3-ethernet" && $3==d {print $1; exit}')
[[ -n $UUID ]] || UUID=$(nmcli -g UUID,NAME con show | awk -F: -v n="$NAME" '$2==n {print $1; exit}')
if [[ -z $UUID ]]; then
  nmcli con add type ethernet ifname "$EXAM_IF" con-name "$NAME" >/dev/null
  UUID=$(nmcli -g UUID,NAME con show | awk -F: -v n="$NAME" '$2==n {print $1; exit}')
fi

nmcli con mod "$UUID" \
  connection.id "$NAME" connection.interface-name "$EXAM_IF" connection.autoconnect yes \
  ipv4.method manual ipv4.addresses "$EXAM_ADDR" ipv4.gateway "" \
  ipv4.never-default yes ipv4.ignore-auto-dns yes ipv4.dns "" \
  ipv6.method disabled
nmcli con up "$UUID" >/dev/null

# The Pi's Wi-Fi must stay on the management network, never join the exam AP
for c in $(nmcli -g NAME,TYPE con show | awk -F: '$2=="802-11-wireless"{print $1}'); do
  ssid=$(nmcli -g 802-11-wireless.ssid con show "$c")
  if [[ $ssid == ZyXEL* ]]; then nmcli con mod "$c" connection.autoconnect no; echo "disabled autoconnect of Wi-Fi profile $c"; fi
done

ip -br addr show "$EXAM_IF"
ip route

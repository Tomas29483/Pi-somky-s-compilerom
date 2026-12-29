#!/usr/bin/env bash
# Firewall of the exam server. Run as root; safe to re-run (provision.sh and install-app.sh do).
#   exam interface (eth0):     from the exam network: the student side (443), the teacher side
#                              (https://<exam address>:8443/) and SSH
#   internet side (wlan0):     SSH and the teacher side: https://<Wi-Fi address>/ (443 is
#                              redirected to the teacher listener on 8443, because the
#                              student listener already owns 443 on the exam address)
# Nothing is forwarded between the two networks.
set -euo pipefail
EXAM_IF=${EXAM_IF:-eth0}             # exam network, 192.168.10.0/24 (Wi-Fi AP, no internet)
EXAM_NET=${EXAM_NET:-192.168.10.0/24}
EXAM_PORT=${EXAM_PORT:-443}          # student API + websocket
MGMT_IF=${MGMT_IF:-wlan0}            # internet-connected network
TEACHER_PORT=${TEACHER_PORT:-8443}   # teacher UI + API

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)"; exit 1; }

cat > /etc/nftables.conf <<NFT
#!/usr/sbin/nft -f
# Managed by pisomky deploy/pi/firewall.sh
flush ruleset

table inet pisomky {
  chain input {
    type filter hook input priority 0; policy drop;
    ct state established,related accept
    ct state invalid drop
    iif lo accept
    meta l4proto { icmp, ipv6-icmp } accept
    # DHCP client on the internet side
    iifname "$MGMT_IF" udp sport 67 udp dport 68 accept
    # Management: SSH from the internet side (and from the exam network, below)
    iifname "$MGMT_IF" tcp dport 22 accept
    # Teacher UI + API on the internet side: only as 443 redirected below (ct status dnat),
    # so $TEACHER_PORT itself is not a second public address there
    iifname "$MGMT_IF" tcp dport $TEACHER_PORT ct status dnat accept
    # Student API + websocket: only on the exam interface
    iifname "$EXAM_IF" ip saddr $EXAM_NET tcp dport $EXAM_PORT accept
    # SSH and the teacher side from the exam network too; the teacher side on its own port,
    # because the student listener owns $EXAM_PORT on the exam address
    iifname "$EXAM_IF" ip saddr $EXAM_NET tcp dport { 22, $TEACHER_PORT } accept
  }
  chain prerouting {
    type nat hook prerouting priority dstnat;
    # https://<Wi-Fi address>/ -> teacher listener
    iifname "$MGMT_IF" tcp dport 443 redirect to :$TEACHER_PORT
  }
  chain forward {
    type filter hook forward priority 0; policy drop;
  }
  chain output {
    type filter hook output priority 0; policy accept;
    # Nothing leaves on the exam interface except to the exam network
    oifname "$EXAM_IF" ip daddr != $EXAM_NET drop
  }
}
NFT
nft -c -f /etc/nftables.conf
systemctl enable --quiet nftables
systemctl restart nftables
echo "firewall: teacher side on $MGMT_IF:443 (-> $TEACHER_PORT), student side on $EXAM_IF:$EXAM_PORT, teacher side and SSH on $EXAM_IF:$TEACHER_PORT and :22"

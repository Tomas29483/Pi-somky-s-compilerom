#!/usr/bin/env bash
# Connect the Pi's Wi-Fi (wlan0) to a network with internet. Interactive; run as root on the Pi:
#   sudo bash wifi.sh          (setup.sh does it: "Connect the Pi to the internet")
# Password networks (WPA2/WPA3), school/company networks with a user name (802.1X) and open ones.
# The exam network on eth0 is not touched: the Pi is on both networks at once.
# A network that is not listed can be typed in. If it is out of range (preparing the Pi somewhere
# else), it is only saved, and the Pi joins it by itself once it is there.
#
# Switching the Wi-Fi can cut the SSH session this runs in, so the switch itself runs detached
# (systemd-run). If it fails, the Pi goes back to the network it was on.
# Passwords are typed here and handed to NetworkManager over stdin, never on a command line.
set -uo pipefail
WIFI_IF=${MGMT_IF:-wlan0}
EXAM_PREFIX=192.168.10.          # exam network (eth0); the Wi-Fi must never be in it
EXAM_SSID='ZyXEL*'               # the exam access point, see exam-network.sh
LOG=/var/log/pisomky-wifi.log    # readable by everyone, no passwords in it
SELF=$(readlink -f "${BASH_SOURCE[0]}")

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)"; exit 1; }
command -v nmcli >/dev/null || { echo "NetworkManager (nmcli) is not installed"; exit 1; }

wifi_addr() { ip -4 -o addr show "$WIFI_IF" 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1; }
online() { curl -fsS -m 10 --interface "$WIFI_IF" -o /dev/null https://deb.debian.org/ 2>/dev/null; }
prop() { nmcli -s -e no -g "$1" con show "$2" 2>/dev/null; }

# ---- the switch, detached: wifi.sh --apply <new uuid> <old uuid or -> <new|saved> --------------
apply() {
  local new=$1 old=$2 kind=$3 out why='' ssid addr u
  ssid=$(prop 802-11-wireless.ssid "$new")
  echo "connecting to '$ssid'..."
  if ! out=$(nmcli --wait 60 con up uuid "$new" ifname "$WIFI_IF" 2>&1); then
    why="$(grep -m 1 '^Error' <<<"$out" || tail -n 1 <<<"$out")
Most often the password or user name is wrong, or the signal is too weak."
  else
    addr=$(wifi_addr)
    if [[ $addr == "$EXAM_PREFIX"* ]]; then
      why="it uses the same addresses as the exam network ($addr), the two would collide"
    fi
  fi
  if [[ -n $why ]]; then
    echo "could not use '$ssid': $why"
    nmcli con down uuid "$new" >/dev/null 2>&1
    [[ $kind == saved ]] || nmcli con delete uuid "$new" >/dev/null 2>&1
    if [[ $old != - && $old != "$new" ]]; then
      echo "going back to '$(prop 802-11-wireless.ssid "$old")'..."
      nmcli --wait 60 con up uuid "$old" ifname "$WIFI_IF" >/dev/null 2>&1 || echo "that failed too"
    fi
    echo "Wi-Fi address now: $(wifi_addr)"
    echo "RESULT failed"
    return
  fi
  nmcli con mod uuid "$new" connection.autoconnect yes 2>/dev/null   # (warns when two profiles have the same name)
  if [[ $kind == new ]]; then   # the new login replaces older ones saved for the same network
    for u in $(saved_for "$ssid"); do [[ $u == "$new" ]] || nmcli con delete uuid "$u" >/dev/null; done
  fi
  echo "connected to '$ssid', Wi-Fi address: $addr"
  if online; then
    echo "internet: works"
    echo "RESULT online"
  else
    echo "internet: NOT reachable. The network may need a login on a web page, or block the Pi."
    echo "RESULT connected"
  fi
}

saved_for() {   # uuids of the Wi-Fi profiles saved for an SSID
  local u
  for u in $(nmcli -g UUID,TYPE con show | awk -F: '$2=="802-11-wireless"{print $1}'); do
    [[ $(prop 802-11-wireless.ssid "$u") == "$1" ]] && echo "$u"
  done
}

if [[ ${1:-} == --apply ]]; then
  apply "$2" "$3" "$4" >> "$LOG" 2>&1
  exit 0
fi

# ---- questions ----------------------------------------------------------------------------------
NEW=''   # profile created here and not yet handed to the switch: removed on exit / Ctrl-C
trap '[[ -z $NEW ]] || nmcli con delete uuid "$NEW" >/dev/null 2>&1' EXIT
trap 'echo; exit 130' INT TERM HUP
ask() { local v; IFS= read -r -p "$1" v || exit 1; printf '%s' "$v"; }
ask_secret() {   # sets SECRET
  while :; do
    IFS= read -r -s -p "$1" SECRET || exit 1
    echo
    if [[ -z $SECRET ]]; then echo "the password must not be empty"
    elif [[ $SECRET =~ ^[[:space:]] || $SECRET =~ [[:space:]]$ ]]; then echo "must not start or end with a space"
    else return 0; fi
  done
}
set_secret() {   # <uuid> <property> <value>: over stdin, then checks that it was stored exactly
  printf 'set %s %s\nsave persistent\nquit\n' "$2" "$3" | nmcli con edit uuid "$1" >/dev/null 2>&1
  [[ $(prop "$2" "$1") == "$3" ]] || { echo "NetworkManager did not accept the password"; exit 1; }
}

nmcli radio wifi on
OLD=$(nmcli -g GENERAL.CON-UUID dev show "$WIFI_IF" 2>/dev/null)
echo
if [[ -n $OLD ]]; then
  echo "Now connected to '$(prop 802-11-wireless.ssid "$OLD")', Wi-Fi address $(wifi_addr)"
else
  echo "The Pi's Wi-Fi is not connected."
fi
if online; then echo "Internet: works"; else echo "Internet: not reachable"; fi

load_networks() {   # <rescan: yes|no>: sets ssids, secs, sigs (strongest first, without the exam network)
  local sig sec name s
  ssids=() secs=() sigs=()
  while IFS=: read -r sig sec name; do
    name=${name//\\:/:} name=${name//\\\\/\\}
    # shellcheck disable=SC2053  # EXAM_SSID is a pattern
    [[ -n $name && $name != $EXAM_SSID ]] || continue
    for s in "${ssids[@]}"; do [[ $s == "$name" ]] && continue 2; done
    ssids+=("$name") secs+=("$sec") sigs+=("$sig")
  done < <(nmcli -t -f SIGNAL,SECURITY,SSID dev wifi list ifname "$WIFI_IF" --rescan "$1" 2>/dev/null | sort -t: -k1,1nr)
}
in_range() {   # <ssid>: sets SEC when the network is among the loaded ones
  local i
  for i in "${!ssids[@]}"; do [[ ${ssids[i]} == "$1" ]] && { SEC=${secs[i]}; return 0; }; done
  return 1
}
look_for() {   # <ssid>: calls the network by its name, which a hidden one answers to
  local i
  in_range "$1" && return 0
  echo "Looking for '$1'..."
  for ((i = 0; i < 10; i++)); do
    (( i % 4 )) || nmcli dev wifi rescan ifname "$WIFI_IF" ssid "$1" >/dev/null 2>&1
    sleep 1
    load_networks no
    in_range "$1" && return 0
  done
  return 1
}

SSID='' SEC='' HIDDEN=no LATER=no
while [[ -z $SSID ]]; do
  echo "Searching for networks..."
  load_networks yes
  for i in "${!ssids[@]}"; do
    printf '  %2d) %-32s %3s%%  %s\n' $((i + 1)) "${ssids[i]}" "${sigs[i]}" "${secs[i]:-open}"
  done
  (( ${#ssids[@]} )) || echo "  none found"
  echo "   o) Other: type the name of a network (not listed, hidden, or one the Pi will use elsewhere)"
  c=$(ask "Number, [o]ther, [r]escan or [q]uit: ")
  case $c in
    q|Q) exit 0 ;;
    r|R|'') ;;
    o|O|h|H)
      name=$(ask "Network name (SSID), exactly as it is written, capitals too: ")
      [[ -n $name ]] || continue
      if (( $(printf '%s' "$name" | wc -c) > 32 )); then echo "a network name has at most 32 characters"; continue; fi
      # shellcheck disable=SC2053
      if [[ $name == $EXAM_SSID ]]; then echo "that is the exam network, it has no internet"; continue; fi
      if in_range "$name"; then SSID=$name; continue; fi   # it was in the list
      HIDDEN=yes   # the Pi has to call it by name
      if look_for "$name"; then
        echo "Found it (${SEC:-open})."
      else
        echo "'$name' is not in range of the Pi (or the name is wrong)."
        echo "  1) save it for later: the Pi joins it by itself when it is in range"
        echo "  2) try to connect now"
        echo "  3) back to the list"
        case $(ask "Choice [1]: ") in 1|'') LATER=yes ;; 2) LATER=no ;; *) HIDDEN=no; continue ;; esac
        echo "How does '$name' log in?"
        echo "  1) password   2) user name and password (school/company, 802.1X)   3) open, no password"
        echo "  4) password, WPA3 only (rare; networks that offer both WPA2 and WPA3 are 1)"
        case $(ask "Type [1]: ") in 2) SEC='WPA2 802.1X' ;; 3) SEC='' ;; 4) SEC=WPA3 ;; *) SEC=WPA2 ;; esac
      fi
      SSID=$name ;;
    *)
      if [[ $c =~ ^[0-9]{1,3}$ ]] && (( 10#$c >= 1 && 10#$c <= ${#ssids[@]} )); then
        SSID=${ssids[10#$c - 1]} SEC=${secs[10#$c - 1]}
      else
        echo "unknown choice: '$c'"
      fi ;;
  esac
done

UUID='' KIND=new
saved=$(saved_for "$SSID" | head -n 1)
if [[ -n $saved ]]; then
  a=$(ask "The login for '$SSID' is already saved. Use it? [Y/n] ")
  [[ $a == [nN]* ]] || UUID=$saved KIND=saved
fi

if [[ -z $UUID ]]; then
  UUID=$(cat /proc/sys/kernel/random/uuid)
  args=(type wifi ifname "$WIFI_IF" con-name "$SSID" ssid "$SSID" connection.uuid "$UUID"
        connection.autoconnect no 802-11-wireless.hidden "$HIDDEN")
  SECRET_PROP=''
  case $SEC in
    *802.1X*)
      echo "'$SSID' needs a user name and a password (school/company network)."
      user=''; while [[ -z $user ]]; do user=$(ask "User name (often with @domain): "); done
      ask_secret "Password: "
      echo "Login method: 1) PEAP / MSCHAPv2 (most common, also eduroam)   2) TTLS / PAP"
      if [[ $(ask "Method [1]: ") == 2 ]]; then eap=ttls inner=pap; else eap=peap inner=mschapv2; fi
      echo "Domain of the network's login server (ask the school's IT). Without it the Pi cannot tell a"
      echo "fake network with the same name from the real one, and could give it the password."
      dom=$(ask "Login server domain [do not check]: ")
      args+=(wifi-sec.key-mgmt wpa-eap 802-1x.eap "$eap" 802-1x.phase2-auth "$inner" 802-1x.identity "$user")
      [[ -z $dom ]] || args+=(802-1x.system-ca-certs yes 802-1x.domain-suffix-match "$dom")
      SECRET_PROP=802-1x.password ;;
    *WPA*)
      while :; do
        ask_secret "Password of '$SSID': "
        [[ $SEC != *WPA1* && $SEC != *WPA2* ]] || (( ${#SECRET} >= 8 && ${#SECRET} <= 64 )) && break
        echo "a Wi-Fi password has at least 8 characters"
      done
      if [[ $SEC == *WPA3* && $SEC != *WPA2* ]]; then args+=(wifi-sec.key-mgmt sae); else args+=(wifi-sec.key-mgmt wpa-psk); fi
      SECRET_PROP=802-11-wireless-security.psk ;;
    *WEP*) echo "WEP networks are not supported"; exit 1 ;;
    *) echo "'$SSID' is open (no password): other people nearby can see the Pi's unencrypted traffic." ;;
  esac
  NEW=$UUID
  out=$(nmcli con add "${args[@]}" 2>&1) || { echo "could not save the network: $out"; exit 1; }
  [[ -z $SECRET_PROP ]] || set_secret "$UUID" "$SECRET_PROP" "$SECRET"
  SECRET=''
fi

# SSH and the teacher side are open on whatever network wlan0 is on (firewall.sh)
echo
echo "On '$SSID', everyone there can reach the Pi's SSH login and teacher login page."
if [[ $LATER == yes ]]; then
  a=$(ask "Save '$SSID' for later? [Y/n] ")
  [[ $a != [nN]* ]] || exit 0
  nmcli con mod uuid "$UUID" connection.autoconnect yes 2>/dev/null || { echo "could not save the network"; exit 1; }
  NEW=''
  if [[ $KIND == new ]]; then   # the new login replaces older ones saved for the same network
    for u in $(saved_for "$SSID"); do [[ $u == "$UUID" ]] || nmcli con delete uuid "$u" >/dev/null; done
  fi
  echo "Saved. The Pi joins '$SSID' by itself when it is in range and no other saved Wi-Fi is connected."
  echo "The name and the login could not be checked from here. To correct the login, type the same name again."
  exit 0
fi
echo "If you are connected to the Pi over its Wi-Fi, this connection can stop now."
a=$(ask "Connect the Pi to '$SSID'? [Y/n] ")
[[ $a != [nN]* ]] || exit 0

: > "$LOG"; chmod 644 "$LOG"
systemd-run --quiet --collect --unit "pisomky-wifi-$$" bash "$SELF" --apply "$UUID" "${OLD:--}" "$KIND" \
  || { echo "could not start the switch"; exit 1; }
NEW=''   # from here on the switch owns the profile
for ((i = 0; i < 150; i++)); do
  if grep -q '^RESULT' "$LOG"; then break; fi
  sleep 1
done
grep -v '^RESULT' "$LOG"
case $(sed -n 's/^RESULT //p' "$LOG") in online) exit 0 ;; connected) exit 4 ;; *) exit 3 ;; esac

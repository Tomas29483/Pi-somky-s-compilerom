#!/usr/bin/env bash
# Set up and maintain the exam server (Raspberry Pi 5, Debian 13) from the dev laptop, interactively.
#   deploy/pi/setup.sh                                      # asks for the Pi's address, then a menu
#   deploy/pi/setup.sh --host 192.168.100.60 [--user pisomkar] [ACTION]
# ACTION runs one menu item and exits: setup | provision | deploy | teacher | release | status | internet
# (PI_HOST / PI_USER in the environment work like --host / --user.)
#
# It only wraps the other scripts: provision.sh (with firewall.sh, exam-network.sh, rpm-extract.py),
# deploy.sh (-> install-app.sh), wifi.sh, client-release.sh and the server's create-teacher CLI.
# The address asked for is where this computer reaches the Pi: its internet-side (Wi-Fi, wlan0)
# address, which comes from DHCP, or 192.168.10.10 from the exam network. The last one used is
# remembered in ~/.config/pisomky/setup.conf.
# The exam-network address (192.168.10.10) is fixed: it is compiled into the student app.
# Passwords (SSH login, sudo, teacher) are typed into ssh/sudo or sent over ssh's stdin, never
# stored or put on a command line.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
PI_DIR=$ROOT/deploy/pi
NET_RS=$ROOT/client/src-tauri/src/net.rs
CONF=$HOME/.config/pisomky/setup.conf
DEFAULT_HOST=192.168.100.53
DEFAULT_USER=pisomkar
EXAM_IP=192.168.10.10           # fixed: built into the student app together with the pinned key
TEACHER_PORT=8443               # teacher side on the exam address (443 there is the student side)
REMOTE_PROVISION_DIR=pisomky-provision   # copy of deploy/pi in the SSH user's home on the Pi
SSH_KEY=$HOME/.ssh/id_ed25519

if [[ -t 1 ]]; then
  B=$'\e[1m' RED=$'\e[1;31m' GRN=$'\e[32m' YEL=$'\e[33m' N=$'\e[0m'
else
  B='' RED='' GRN='' YEL='' N=''
fi

PI_HOST_ARG=${PI_HOST:-} PI_USER_ARG=${PI_USER:-}   # environment overrides, like --host / --user
PI_HOST='' PI_USER='' SAVED_HOST='' SAVED_USER='' REBOOT_NEEDED=0 LAST_RC=0
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# ---- helpers ------------------------------------------------------------------
header() { printf '\n%s==== %s ====%s\n' "$B" "$*" "$N"; }
info() { printf '%s\n' "$*"; }
warn() { printf '%sWARNING: %s%s\n' "$YEL" "$*" "$N" >&2; }
err() { printf '%sERROR: %s%s\n' "$RED" "$*" "$N" >&2; }
die() { err "$*"; exit 1; }    # inside a menu action this ends the action, not the script

# confirm "question" [y|n]: default answer n unless given
confirm() {
  local def=${2:-n} hint='[y/N]' a
  [[ $def == y ]] && hint='[Y/n]'
  read -r -p "$1 $hint " a || return 1
  a=${a:-$def}
  [[ $a == [yY]* ]]
}

# quote one word for the remote (POSIX) shell
sq() {
  local q="'\\''"
  printf "'%s'" "${1//\'/$q}"
}

valid_ipv4() {
  local o
  [[ $1 =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  for o in "${BASH_REMATCH[@]:1}"; do
    [[ $o == 0 || $o != 0* ]] || return 1   # no leading zeros (some tools read them as octal)
    (( 10#$o <= 255 )) || return 1
  done
}
valid_user() { [[ $1 =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; }
in_exam_net() { [[ $1 == 192.168.10.* ]]; }
teacher_url() {   # as reachable from the network this computer uses
  if [[ $PI_HOST == "$EXAM_IP" ]]; then printf 'https://%s:%s/' "$EXAM_IP" "$TEACHER_PORT"; else printf 'https://%s/' "$PI_HOST"; fi
}

target() { printf '%s@%s' "$PI_USER" "$PI_HOST"; }
ssh_batch() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$(target)" "$@"; }
ssh_tty() { ssh -t -o ConnectTimeout=10 "$(target)" "$@"; }   # where sudo asks for its password
probe() { ssh -n -o BatchMode=yes -o ConnectTimeout=5 "$(target)" true >/dev/null 2>&1; }
require_ssh() {
  probe || die "cannot log in to $(target) with the SSH key; use 'Change Pi address / re-check SSH' first"
}

# ---- saved address ------------------------------------------------------------
load_conf() {
  local k v
  [[ -f $CONF ]] || return 0
  while IFS='=' read -r k v; do
    if [[ $k == PI_HOST ]] && valid_ipv4 "$v"; then SAVED_HOST=$v; fi
    if [[ $k == PI_USER ]] && valid_user "$v"; then SAVED_USER=$v; fi
  done < "$CONF"
}

save_conf() {
  mkdir -p "$(dirname "$CONF")"
  printf '# written by deploy/pi/setup.sh: last used Pi\nPI_HOST=%s\nPI_USER=%s\n' \
    "$PI_HOST" "$PI_USER" > "$CONF"
  SAVED_HOST=$PI_HOST SAVED_USER=$PI_USER
}

check_host() {   # prints why an address is not usable
  if ! valid_ipv4 "$1"; then err "not an IPv4 address: '$1'"; return 1; fi
  if in_exam_net "$1" && [[ $1 != "$EXAM_IP" ]]; then
    warn "$1 is on the exam network, where a Pi that is set up is always $EXAM_IP"
    info "Use it only for a new Pi: connect it to the internet with it, then switch to its Wi-Fi address."
    confirm "Use $1?" || return 1
  fi
}

prompt_address() {
  local def_host=${SAVED_HOST:-$DEFAULT_HOST} def_user=${PI_USER:-${SAVED_USER:-$DEFAULT_USER}} h u
  header "Pi address"
  info "The address where this computer reaches the Pi, for SSH and the teacher UI:"
  info " - on the Pi's internet-side network (Wi-Fi, wlan0): its address there, from DHCP, so it can"
  info "   change (see the router or the Pi's screen)"
  info " - on the exam network: always $EXAM_IP (fixed, built into the student app)"
  while :; do
    read -r -p "Pi IP address [$def_host]: " h || exit 1
    h=${h//[[:space:]]/}
    h=${h:-$def_host}
    check_host "$h" && break
  done
  while :; do
    read -r -p "SSH user [$def_user]: " u || exit 1
    u=${u//[[:space:]]/}
    u=${u:-$def_user}
    valid_user "$u" && break
    err "not a valid user name: '$u'"
  done
  PI_HOST=$h PI_USER=$u
  save_conf
}

# ---- SSH connection -----------------------------------------------------------
setup_key_login() {
  command -v ssh-copy-id >/dev/null || { err "ssh-copy-id is not installed"; return 1; }
  info "Logging in without a password needs this computer's SSH key on the Pi (ssh-copy-id)."
  info "You type the password of $PI_USER on the Pi once, into ssh itself; this script never sees it."
  if ! ssh-keygen -F "$PI_HOST" >/dev/null 2>&1; then
    info "First connection to $PI_HOST: ssh shows the Pi's host key fingerprint. Compare it with the one"
    info "on the Pi (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub) before answering 'yes'."
  fi
  confirm "Set up key login for $(target) now?" y || return 1
  if [[ ! -f $SSH_KEY ]]; then
    info "No SSH key yet: creating $SSH_KEY (you may give it a passphrase)."
    mkdir -p -m 700 "$(dirname "$SSH_KEY")"
    ssh-keygen -t ed25519 -f "$SSH_KEY" -C "${USER:-$(id -un)}@${HOSTNAME:-laptop} pisomky" || return 1
  fi
  ssh-copy-id -i "$SSH_KEY.pub" -o ConnectTimeout=10 "$(target)" || return 1
  info "If the key has a passphrase and the check still fails, load it into the agent: ssh-add"
}

# Check the SSH login; offers to set up key login or to change the address. Returns 1 if skipped.
connect() {
  local out c
  while :; do
    header "Checking SSH to $(target)"
    # shellcheck disable=SC2016  # expanded on the Pi
    if out=$(ssh_batch '. /etc/os-release 2>/dev/null; echo "$(hostname), $(uname -m), ${PRETTY_NAME:-?}"' 2>&1 </dev/null); then
      info "${GRN}connected:${N} ${out//$'\r'/}"
      return 0
    fi
    out=${out//$'\r'/}
    if [[ $out == *"IDENTIFICATION HAS CHANGED"* ]]; then
      err "the Pi's host key differs from the one remembered for $PI_HOST in ~/.ssh/known_hosts"
      info "Either the Pi was reinstalled, or the address now belongs to another device (DHCP)."
      info "Only if you are sure it is the Pi: ssh-keygen -R $PI_HOST, then retry."
    elif [[ $out == *"Permission denied"* || $out == *"Host key verification failed"* ]]; then
      warn "key login to $(target) does not work yet"
      if setup_key_login; then continue; fi
    else
      err "cannot reach $(target): $(tail -n 1 <<<"$out")"
      info "Is the Pi on and on the same network as this computer? Its address may have changed (DHCP)."
    fi
    read -r -p "[r]etry, [c]hange address, [s]kip: " c || exit 1
    case $c in
      c|C) prompt_address ;;
      s|S) warn "no working SSH connection; menu actions will fail until it works"; return 1 ;;
      *) ;;
    esac
  done
}

# ---- pins ---------------------------------------------------------------------
app_pin() {   # the pin built into the student app (default in net.rs)
  sed -n '/const SPKI_PIN/,/^};/ s/.*None => "\([^"]*\)".*/\1/p' "$NET_RS" 2>/dev/null | head -n 1
}

# check_pin <pin from the Pi>: returns 1 (after a loud warning) if it is not the app's pin
check_pin() {
  local pi_pin=$1 want
  want=$(app_pin)
  header "Client pin check"
  [[ -n $want ]] || { warn "could not read the built-in pin from $NET_RS"; return 0; }
  [[ -n $pi_pin ]] || { warn "could not read the pin from the Pi (is the app installed?)"; return 0; }
  info "pin of the Pi's student-side certificate: $pi_pin"
  info "pin built into the student app (net.rs):  $want"
  if [[ $pi_pin == "$want" ]]; then
    info "${GRN}OK: the pins match, student apps will connect to $EXAM_IP${N}"
    return 0
  fi
  printf '%s' "$RED"
  cat <<EOF
############################################################################
#  PIN MISMATCH: student apps will NOT connect to this Pi!                 #
############################################################################
The Pi's certificate for $EXAM_IP is not the one the student app pins.
Installed apps refuse the connection, so they cannot download an update from
this Pi either. Either:
 - restore the old /etc/pisomky/tls/server.key and server.crt on the Pi from
   a backup (then deploy again), or
 - rebuild the student app with  PISOMKY_SPKI_PIN=$pi_pin
   (README.md, "Student client") and reinstall it on every laptop.
   deploy/client-release.sh ignores PISOMKY_SPKI_PIN and builds with the
   default in client/src-tauri/src/net.rs, so change it there for releases.
EOF
  printf '%s' "$N"
  return 1
}

# ---- internet on the Pi ---------------------------------------------------------
pi_online() { ssh_batch 'curl -fsS -m 10 -o /dev/null https://deb.debian.org/' </dev/null >/dev/null 2>&1; }

connect_internet() {
  local rc=0 res
  header "Connecting the Pi to the internet (Wi-Fi)"
  info "Works for networks with a password, with a user name and password (school, eduroam) and open ones."
  info "A network that is not in range now (e.g. the school's) can be saved for later: choose 'other'."
  info "The exam network (cable) stays as it is: the Pi uses both at once."
  if ! in_exam_net "$PI_HOST"; then
    warn "you are connected over the Pi's Wi-Fi: if it moves to another network, this connection stops"
    info "and the Pi gets a new address. From the exam network ($EXAM_IP) you would stay connected."
  fi
  scp -q -o BatchMode=yes -o ConnectTimeout=10 "$PI_DIR/wifi.sh" "$(target):pisomky-wifi.sh" || return 1
  info "sudo asks for the password of $PI_USER."
  ssh -t -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=6 "$(target)" \
    'sudo bash pisomky-wifi.sh' || rc=$?
  case $rc in
    0) return 0 ;;
    4) warn "the Pi is on the Wi-Fi but has no internet"; return 1 ;;
    255) ;;   # the SSH connection broke: normal when the Pi's Wi-Fi changed
    *) err "the Pi was not connected to a new network"; return 1 ;;
  esac
  info "The connection to the Pi stopped; waiting for it to answer at $PI_HOST again (up to 2 minutes)..."
  for ((rc = 0; rc < 24; rc++)); do
    if probe; then
      res=$(ssh_batch 'cat /var/log/pisomky-wifi.log' </dev/null || true)
      if [[ $res == *RESULT* ]]; then
        grep -v '^RESULT' <<<"$res"
        [[ $res == *"RESULT online"* ]]; return
      fi
    fi
    sleep 5
  done
  warn "the Pi does not answer at $PI_HOST any more: it is probably on the new network, with a new address"
  info "Connect this computer to the same network (find the Pi's address in the router), or to the exam"
  info "network (address $EXAM_IP), then choose 'Change Pi address'. 'Show status' lists its addresses."
  return 1
}

ensure_internet() {   # before steps that download things on the Pi
  if pi_online; then return 0; fi
  warn "the Pi has no internet, this step needs it to download software"
  confirm "Connect the Pi to a Wi-Fi network now?" y || die "the Pi has no internet"
  connect_internet || true
  pi_online || die "the Pi still has no internet"
}

require_own_address() {   # provisioning gives eth0 its fixed address, which would cut this connection
  if in_exam_net "$PI_HOST" && [[ $PI_HOST != "$EXAM_IP" ]]; then
    die "provisioning changes the Pi's exam-network address from $PI_HOST to $EXAM_IP, which would cut this connection: connect the Pi to the internet (Wi-Fi), then use 'Change Pi address' with its Wi-Fi address"
  fi
}

# ---- steps --------------------------------------------------------------------
copy_provision_files() {
  header "Copying deploy/pi to the Pi (~/$REMOTE_PROVISION_DIR)"
  ssh_batch "rm -rf $REMOTE_PROVISION_DIR && mkdir -p $REMOTE_PROVISION_DIR" </dev/null
  scp -q -r -o BatchMode=yes -o ConnectTimeout=10 "$PI_DIR"/* "$(target):$REMOTE_PROVISION_DIR/"
  info "copied: $(cd "$PI_DIR" && echo *)"
}

run_provision() {   # sets REBOOT_NEEDED
  local log=$TMP/provision.log
  header "Provisioning the Pi (sudo bash provision.sh)"
  [[ $PI_HOST != "$EXAM_IP" ]] || warn "you are connected over the exam network, which this step reconfigures: the connection may drop (then just re-run)"
  info "Installs Node, Python (compiled from source), PHP, .NET, MySQL and isolate at pinned versions, the"
  info "firewall and the fixed exam-network address $EXAM_IP on eth0. The first run takes long; later runs"
  info "skip what is installed. Keep this computer awake: a dropped SSH connection stops it (just re-run)."
  info "Log on the Pi: /var/log/pisomky-provision.log. sudo asks for the password of $PI_USER."
  ssh_tty "sudo bash $REMOTE_PROVISION_DIR/provision.sh" | tee "$log"
  if grep -q 'REBOOT NEEDED' "$log"; then REBOOT_NEEDED=1; else REBOOT_NEEDED=0; fi
}

reboot_and_wait() {
  local i
  header "Rebooting the Pi"
  ssh_tty 'sudo systemctl reboot' || true   # the connection drops while it shuts down
  info "waiting for the Pi to go down..."
  for ((i = 0; i < 40; i++)); do
    probe || break
    sleep 3
  done
  probe && die "the Pi did not reboot (wrong sudo password?)"
  info "waiting for the Pi to come back (up to 5 minutes)..."
  for ((i = 0; i < 60; i++)); do
    sleep 5
    if probe; then info "${GRN}the Pi is back${N}"; return 0; fi
  done
  die "the Pi did not come back at $PI_HOST. It may have a new address (DHCP): find it, choose 'Change Pi address', then 'Provision only' to finish"
}

provision_with_reboot() {
  copy_provision_files
  run_provision
  (( REBOOT_NEEDED )) || return 0
  header "Reboot needed (memory cgroup controller for the isolate sandbox)"
  confirm "Reboot the Pi now and wait for it to come back?" y \
    || die "not rebooted: reboot the Pi and run 'Provision only' again, or the sandbox (and the app) will not start"
  reboot_and_wait
  info "Provisioning again so that isolate starts with the memory controller enabled."
  run_provision
  (( REBOOT_NEEDED == 0 )) || die "provision.sh still asks for a reboot: check /boot/firmware/cmdline.txt on the Pi"
}

check_local_tools() {
  local t
  for t in npm rsync ssh scp; do
    command -v "$t" >/dev/null || die "'$t' is not installed on this computer"
  done
}

# Install the npm workspace (server, shared, teacher-ui, client) on this computer when it is missing
# or older than package-lock.json. Exactly the locked versions (npm ci); needs internet only then.
ensure_npm_workspace() {
  local installed=$ROOT/node_modules/.package-lock.json   # written by npm at the end of an install
  if [[ -f $installed && ! $ROOT/package-lock.json -nt $installed ]]; then return 0; fi
  header "Installing the npm packages on this computer (npm ci)"
  info "They are missing or older than package-lock.json. Needs internet, takes a few minutes."
  npm --prefix "$ROOT" ci --no-audit --no-fund \
    || die "npm ci failed, see above (is this computer connected to the internet?)"
}

deploy_app() {
  local log=$TMP/deploy.log pin
  header "Deploying the app (deploy/pi/deploy.sh)"
  info "Builds the teacher UI here, copies the repo to ~/pisomky-src on the Pi (with client/release/, if"
  info "there is a student-app update in it) and runs install-app.sh with sudo (asks for the password)."
  check_local_tools
  ensure_npm_workspace
  PI=$(target) "$PI_DIR/deploy.sh" | tee "$log"
  pin=$(awk '/certificate SPKI sha256/ { getline; print; exit }' "$log" | tr -d '\r[:space:]')
  check_pin "$pin" || true
}

create_teacher() {
  local user name pw pw2 dir writer rc=0 script
  header "Create or reset a teacher account"
  info "An existing username gets the new password and display name; their classes and exams stay."
  while :; do
    read -r -p "Username (login): " user || return 1
    user=${user,,}
    [[ $user =~ ^[a-z0-9._-]{1,64}$ ]] && break
    err "use 1-64 characters: a-z, 0-9, '.', '_', '-'"
  done
  while :; do
    IFS= read -r -p "Display name (e.g. Meno Učiteľa): " name || return 1
    name=${name#"${name%%[![:space:]]*}"} name=${name%"${name##*[![:space:]]}"}   # trim
    [[ -n ${name//[[:space:]]/} && ${#name} -le 128 ]] && break
    err "the display name must not be empty (max 128 characters)"
  done
  while :; do
    IFS= read -r -s -p "Password (at least 10 characters): " pw || return 1
    echo
    if (( ${#pw} < 10 )); then err "too short"; continue; fi
    if [[ $pw =~ ^[[:space:]] || $pw =~ [[:space:]]$ ]]; then err "must not start or end with a space"; continue; fi
    IFS= read -r -s -p "Repeat the password: " pw2 || return 1
    echo
    [[ $pw == "$pw2" ]] && break
    err "the passwords differ, again"
  done
  confirm "Save teacher '$user' ($name) on the Pi?" y || return 0
  require_ssh

  # sudo needs the terminal (ssh -t), so the password cannot simply be piped into that ssh. It goes
  # over a second ssh's stdin into a FIFO in a private directory on the Pi (no file on disk, never
  # on a command line); the ssh -t session opens the FIFO, removes it and feeds it to the CLI.
  # shellcheck disable=SC2016  # expanded on the Pi
  dir=$(ssh_batch 'd=$(mktemp -d) && mkfifo -m 600 "$d/pw" && echo "$d"' </dev/null | tr -d '\r')
  [[ $dir == /* ]] || die "could not prepare a temporary directory on the Pi"
  printf '%s\n' "$pw" | ssh_batch "cat > $(sq "$dir/pw")" &
  writer=$!
  pw='' pw2=''
  # shellcheck disable=SC2016  # expanded on the Pi
  script='exec 3<"$1/pw"; rm -rf "$1"
echo "(sudo: the password of $(id -un) on the Pi)"
sudo -u pisomky bash -c '\''set -a; . /etc/pisomky/server.env; set +a
cd /srv/pisomky/app/server && exec node src/cli.ts create-teacher "$1" "$2"'\'' _ "$2" "$3" <&3'
  ssh_tty "bash -c $(sq "$script") _ $(sq "$dir") $(sq "$user") $(sq "$name")" || rc=$?
  if kill -0 "$writer" 2>/dev/null; then   # the Pi never opened the FIFO: unblock the sender, clean up
    ssh_batch "timeout 10 cat $(sq "$dir/pw") >/dev/null 2>&1; rm -rf $(sq "$dir")" </dev/null || true
  fi
  wait "$writer" || true
  (( rc == 0 )) || die "saving the teacher failed (exit $rc)"
  info "${GRN}Teacher '$user' can log in at $(teacher_url)${N}"
}

# ---- menu actions -------------------------------------------------------------
act_setup() {
  header "Full first-time setup of $(target)"
  info "1. copy deploy/pi to the Pi and run provision.sh (long)"
  info "2. reboot and wait for the Pi if provision.sh asks for it, then provision.sh again"
  info "3. deploy the app (deploy.sh)"
  info "4. create a teacher account"
  info "sudo on the Pi asks for the password of $PI_USER in several steps."
  require_ssh
  check_local_tools
  require_own_address
  confirm "Start the full setup?" y || return 0
  ensure_internet
  ensure_npm_workspace   # before the long part, so a failure shows up right away
  provision_with_reboot
  deploy_app
  if confirm "Create a teacher account now?" y; then create_teacher; fi
  header "Setup finished"
  info "Teacher UI:  $(teacher_url)  (accept the certificate once; compare the fingerprint printed above)"
  info "Student side: https://$EXAM_IP on the exam network (connect eth0 to the exam access point)"
}

act_provision() {
  require_ssh
  require_own_address
  confirm "Copy deploy/pi to $(target) and run provision.sh (can take long)?" y || return 0
  ensure_internet
  provision_with_reboot
}

act_deploy() {
  require_ssh
  confirm "Build and deploy the app to $(target) (restarts the server: not during an exam)?" y || return 0
  ensure_internet
  deploy_app
}

act_internet() {
  require_ssh
  connect_internet
}

act_teacher() {
  require_ssh
  create_teacher
}

act_release() {
  local cur version key
  header "Publish a student-app update"
  cur=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$ROOT/client/src-tauri/tauri.conf.json" | head -n 1)
  info "Builds the student app with cargo-xwin and signs it into client/release/ (deploy/client-release.sh),"
  info "which bumps the version in client/src-tauri (tauri.conf.json, Cargo.toml, Cargo.lock); then deploys"
  info "it to the Pi. Student apps update on their login screen. Current version: ${cur:-?}"
  require_ssh
  check_local_tools
  key=${PISOMKY_SIGNING_KEY:-$HOME/.config/pisomky/updater.key}
  [[ -f $key ]] || die "signing key not found: $key (see README.md, 'Updating the student app from the Pi')"
  [[ -z ${PISOMKY_SERVER:-} ]] || warn "PISOMKY_SERVER is set ($PISOMKY_SERVER): this makes a TEST build, not one for the classroom"
  while :; do
    read -r -p "New version (higher than ${cur:-the current one}, e.g. 1.2.3): " version || return 1
    [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && break
    err "the version must look like 1.2.3"
  done
  confirm "Build, sign and publish version $version (also restarts the server: not during an exam)?" y || return 0
  ensure_internet
  ensure_npm_workspace
  header "Building version $version (deploy/client-release.sh)"
  "$ROOT/deploy/client-release.sh" "$version"
  deploy_app
}

act_status() {
  local log=$TMP/status.log script pin fpr wl
  require_ssh
  header "Status of $(target)"
  # shellcheck disable=SC2016  # expanded on the Pi
  script='systemctl --no-pager --lines=5 status pisomky.service mysqld.service isolate.service
echo
wl=$(ip -4 -o addr show wlan0 2>/dev/null | awk "{print \$4}" | cut -d/ -f1 | head -n 1)
ex=$(ip -4 -o addr show eth0 2>/dev/null | awk "{print \$4}" | cut -d/ -f1 | head -n 1)
echo "Wi-Fi address (wlan0): ${wl:-none}"
echo "exam address (eth0): ${ex:-none (is the exam access point connected?)}"
if curl -fsS -m 10 -o /dev/null https://deb.debian.org/ 2>/dev/null; then echo "internet: works"; else echo "internet: not reachable"; fi
echo "(sudo reads the certificates in /etc/pisomky/tls: the password of $(id -un) on the Pi)"
sudo sh -c '\''c=/etc/pisomky/tls/server.crt t=/etc/pisomky/tls/teacher.crt
if [ -f $c ]; then echo "client pin: $(openssl x509 -in $c -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64)"; else echo "no student-side certificate yet (deploy the app)"; fi
if [ -f $t ]; then
  echo "teacher certificate SHA-256: $(openssl x509 -in $t -noout -fingerprint -sha256 | cut -d= -f2)"
  if [ -n "$1" ] && ! openssl x509 -in $t -noout -ext subjectAltName | tr -d " " | tr "," "\n" | grep -Fxq "IPAddress:$1"; then
    echo "the teacher certificate does not cover $1: deploy the app again to remake it"
  fi
fi'\'' _ "$wl"'
  ssh_tty "bash -c $(sq "$script")" | tee "$log" || true
  pin=$(sed -n 's/^client pin: *//p' "$log" | tr -d '\r' | head -n 1)
  fpr=$(sed -n 's/^teacher certificate SHA-256: *//p' "$log" | tr -d '\r' | head -n 1)
  wl=$(sed -n 's/^Wi-Fi address (wlan0): *//p' "$log" | tr -d '\r' | head -n 1)
  header "Teacher UI"
  info "URL: $(teacher_url)"
  info "from the exam network: https://$EXAM_IP:$TEACHER_PORT/"
  info "certificate SHA-256 (compare with the browser's warning): ${fpr:-unknown}"
  if [[ -n $wl && $wl != none && $wl != "$PI_HOST" && $PI_HOST != "$EXAM_IP" ]]; then
    warn "the Pi's Wi-Fi address is $wl, not $PI_HOST: use 'Change Pi address'"
  fi
  info "Student side: https://$EXAM_IP (fixed)"
  check_pin "$pin" || true
}

act_address() {   # runs in the main shell: changes PI_HOST / PI_USER
  prompt_address
  connect || true
}

# Run an action in a subshell: a failure (or Ctrl-C) ends the action and returns to the menu.
# Never call it in an `||` / `if` context: bash would then ignore set -e inside the action.
# The action's exit status is left in LAST_RC.
run_action() {
  local rc
  trap 'echo; warn "interrupted"' INT
  set +e
  (
    set -e
    "$@"
  )
  rc=$?
  set -e
  trap - INT
  if (( rc == 0 )); then
    info "${GRN}-> done${N}"
  else
    err "the action failed (exit $rc), see above"
  fi
  LAST_RC=$rc
}

menu() {
  local c
  while :; do
    printf '\n%sPisomky server setup%s  Pi: %s  teacher UI: %s  exam network: %s (fixed)\n' \
      "$B" "$N" "$(target)" "$(teacher_url)" "$EXAM_IP"
    cat <<'EOF'
  1) Full first-time setup (provision, reboot if needed, deploy, create a teacher)
  2) Provision only (system packages, MySQL, isolate, firewall, exam network)
  3) Deploy / update the app
  4) Create or reset a teacher account
  5) Publish a student-app update (build, sign, deploy)
  6) Show status (services, client pin, teacher URL and certificate)
  7) Change Pi address / re-check SSH
  8) Connect the Pi to the internet (Wi-Fi: password, user name + password, open)
  q) Quit
EOF
    read -r -p "Choose: " c || { echo; return 0; }
    case $c in
      1) run_action act_setup ;;
      2) run_action act_provision ;;
      3) run_action act_deploy ;;
      4) run_action act_teacher ;;
      5) run_action act_release ;;
      6) run_action act_status ;;
      7) act_address ;;
      8) run_action act_internet ;;
      q|Q) return 0 ;;
      *) err "unknown choice: '$c'" ;;
    esac
  done
}

usage() {
  sed -n '2,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

main() {
  local host=${PI_HOST_ARG:-} user=${PI_USER_ARG:-} action=''
  while (( $# )); do
    case $1 in
      -H|--host) host=${2:?--host needs an address}; shift 2 ;;
      -u|--user) user=${2:?--user needs a name}; shift 2 ;;
      -h|--help) usage; return 0 ;;
      setup|provision|deploy|teacher|release|status|internet) action=$1; shift ;;
      *) usage >&2; die "unknown argument: $1" ;;
    esac
  done
  load_conf
  if [[ -n $user ]]; then valid_user "$user" || die "not a valid user name: $user"; fi
  if [[ -n $host ]]; then
    check_host "$host" || exit 1
    PI_HOST=$host PI_USER=${user:-${SAVED_USER:-$DEFAULT_USER}}
    save_conf
  else
    PI_USER=$user
    prompt_address
  fi
  if [[ -n $action ]]; then
    connect || exit 1
    run_action "act_$action"
    return "$LAST_RC"
  fi
  connect || true
  menu
}

main "$@"

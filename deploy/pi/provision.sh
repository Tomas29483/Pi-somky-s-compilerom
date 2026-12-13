#!/usr/bin/env bash
# Provision the exam server (Raspberry Pi 5, Debian 13 trixie, arm64).
# Run as root:  sudo bash provision.sh
# Idempotent: re-running skips what is already installed at the pinned version.
set -euo pipefail
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)

# ---- Pinned versions (keep fixed for the whole exam period) -----------------
NODE_VERSION=26.15.0          # Node.js LTS "Lithium"
PYTHON_VERSION=3.15.3
PHP_SERIES=8.6                # from packages.sury.org (pinned by apt preferences below)
DOTNET_VERSION=11.0.101       # .NET SDK
MYSQL_VERSION=9.7.4.1         # MySQL 9.7 LTS (hotfix .1), Oracle's el9 aarch64 RPMs unpacked (no Debian arm64 packages exist)
ISOLATE_VERSION=v2.7

# ---- Network layout ---------------------------------------------------------
EXAM_IF=eth0                  # exam network, 192.168.10.0/24 (Wi-Fi AP, no internet)
EXAM_NET=192.168.10.0/24
MGMT_IF=wlan0                 # internet / management
EXAM_PORT=443

APP_USER=pisomky
APP_HOME=/srv/pisomky
ETC=/etc/pisomky
WORK=/var/cache/pisomky-provision

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)"; exit 1; }
mkdir -p "$WORK"
exec > >(tee -a /var/log/pisomky-provision.log) 2>&1
step() { echo; echo "==== $* ===="; }

export DEBIAN_FRONTEND=noninteractive
ARCH=$(dpkg --print-architecture)
[[ $ARCH == arm64 ]] || { echo "expected arm64, got $ARCH"; exit 1; }

# -----------------------------------------------------------------------------
step "apt packages"
apt-get update
apt-get install -y --no-install-recommends \
  build-essential pkg-config git curl ca-certificates xz-utils gnupg \
  libcap-dev libseccomp-dev libsystemd-dev \
  libssl-dev libffi-dev zlib1g-dev libbz2-dev liblzma-dev libsqlite3-dev \
  libreadline-dev libncurses-dev uuid-dev libgdbm-dev libzstd-dev \
  libaio1t64 libnuma1 nftables openssl rsync
ICU=$(apt-cache --names-only search '^libicu[0-9]+$' | awk '{print $1}' | sort -V | tail -1)
apt-get install -y --no-install-recommends "$ICU"

# -----------------------------------------------------------------------------
step "kernel: memory cgroup controller (needed by isolate --cg)"
CMDLINE=/boot/firmware/cmdline.txt
REBOOT_NEEDED=0
if ! grep -qw 'cgroup_enable=memory' "$CMDLINE"; then
  cp "$CMDLINE" "$CMDLINE.bak.$(date +%s)"
  sed -i '1 s/$/ cgroup_enable=memory/' "$CMDLINE"
  REBOOT_NEEDED=1
fi
grep -qw memory /sys/fs/cgroup/cgroup.controllers || REBOOT_NEEDED=1

# -----------------------------------------------------------------------------
step "network isolation: no forwarding, firewall"
cat > /etc/sysctl.d/90-pisomky.conf <<EOF
net.ipv4.ip_forward = 0
net.ipv6.conf.all.forwarding = 0
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
EOF
sysctl --system >/dev/null

cat > /etc/nftables.conf <<EOF
#!/usr/sbin/nft -f
# Managed by pisomky provision.sh
flush ruleset

table inet pisomky {
  chain input {
    type filter hook input priority 0; policy drop;
    ct state established,related accept
    ct state invalid drop
    iif lo accept
    meta l4proto { icmp, ipv6-icmp } accept
    # DHCP client on the management side
    iifname "$MGMT_IF" udp sport 67 udp dport 68 accept
    # Management: SSH only from the management interface (to become VPN-only)
    iifname "$MGMT_IF" tcp dport 22 accept
    # Exam services: only on the exam interface
    iifname "$EXAM_IF" ip saddr $EXAM_NET tcp dport $EXAM_PORT accept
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
EOF
nft -c -f /etc/nftables.conf
systemctl enable nftables
systemctl restart nftables

# Static exam address, no default route via the exam router
bash "$SCRIPT_DIR/exam-network.sh"

# Services that listen on the network and are not needed on an exam server
for s in rpcbind.service rpcbind.socket nfs-blkmap.service; do
  systemctl disable --now "$s" 2>/dev/null || true
done

# -----------------------------------------------------------------------------
step "app user and directories"
id "$APP_USER" &>/dev/null || useradd --system --home-dir "$APP_HOME" --create-home --shell /usr/sbin/nologin "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$APP_HOME" "$APP_HOME/app" /var/lib/pisomky /var/lib/pisomky/data
install -d -o root -g "$APP_USER" -m 750 "$ETC"

# -----------------------------------------------------------------------------
step "Node.js $NODE_VERSION"
if [[ "$(/usr/local/bin/node -v 2>/dev/null)" != "v$NODE_VERSION" ]]; then
  cd "$WORK"
  f=node-v$NODE_VERSION-linux-arm64.tar.xz
  curl -fsSLO "https://nodejs.org/dist/v$NODE_VERSION/$f"
  curl -fsSLO "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
  grep " $f\$" SHASUMS256.txt | sha256sum -c -
  rm -rf "/opt/node/v$NODE_VERSION"; mkdir -p "/opt/node/v$NODE_VERSION"
  tar -xJf "$f" -C "/opt/node/v$NODE_VERSION" --strip-components=1
  for b in node npm npx corepack; do ln -sf "/opt/node/v$NODE_VERSION/bin/$b" "/usr/local/bin/$b"; done
fi
node -v

# -----------------------------------------------------------------------------
step "Python $PYTHON_VERSION (built from source, does not replace system python3)"
PYPREFIX=/opt/python/$PYTHON_VERSION
PYSERIES=${PYTHON_VERSION%.*}
if [[ ! -x $PYPREFIX/bin/python$PYSERIES ]]; then
  cd "$WORK"
  curl -fsSLO "https://www.python.org/ftp/python/$PYTHON_VERSION/Python-$PYTHON_VERSION.tar.xz"
  rm -rf "Python-$PYTHON_VERSION"; tar -xJf "Python-$PYTHON_VERSION.tar.xz"
  cd "Python-$PYTHON_VERSION"
  ./configure --prefix="$PYPREFIX" --with-ensurepip=no --disable-test-modules >/dev/null
  make -j"$(nproc)" >/dev/null
  make altinstall >/dev/null
fi
ln -sf "$PYPREFIX/bin/python$PYSERIES" /usr/local/bin/python$PYSERIES
"$PYPREFIX/bin/python$PYSERIES" -V

# -----------------------------------------------------------------------------
step "PHP $PHP_SERIES (packages.sury.org)"
if [[ ! -f /etc/apt/sources.list.d/php-sury.list ]]; then
  curl -fsSL -o "$WORK/debsuryorg-archive-keyring.deb" https://packages.sury.org/debsuryorg-archive-keyring.deb
  dpkg -i "$WORK/debsuryorg-archive-keyring.deb"
  echo "deb [signed-by=/usr/share/keyrings/debsuryorg-archive-keyring.gpg] https://packages.sury.org/php/ trixie main" \
    > /etc/apt/sources.list.d/php-sury.list
  # Only take PHP packages from sury; everything else stays Debian's
  cat > /etc/apt/preferences.d/php-sury <<EOF
Package: *
Pin: origin packages.sury.org
Pin-Priority: 100

Package: php$PHP_SERIES* php-common
Pin: origin packages.sury.org
Pin-Priority: 600
EOF
  apt-get update
fi
apt-get install -y --no-install-recommends "php$PHP_SERIES-cli" "php$PHP_SERIES-mbstring"
apt-mark hold "php$PHP_SERIES-cli" "php$PHP_SERIES-common" "php$PHP_SERIES-mbstring" >/dev/null
"php$PHP_SERIES" -v | head -1

# -----------------------------------------------------------------------------
step ".NET SDK $DOTNET_VERSION"
if ! /opt/dotnet/dotnet --list-sdks 2>/dev/null | grep -q "^$DOTNET_VERSION "; then
  curl -fsSL -o "$WORK/dotnet-install.sh" https://dot.net/v1/dotnet-install.sh
  bash "$WORK/dotnet-install.sh" --version "$DOTNET_VERSION" --install-dir /opt/dotnet --no-path
fi
ln -sf /opt/dotnet/dotnet /usr/local/bin/dotnet
cat > /etc/profile.d/dotnet.sh <<'EOF'
export DOTNET_ROOT=/opt/dotnet
export DOTNET_CLI_TELEMETRY_OPTOUT=1
export DOTNET_NOLOGO=1
EOF
DOTNET_CLI_TELEMETRY_OPTOUT=1 /opt/dotnet/dotnet --list-sdks

# -----------------------------------------------------------------------------
step "MySQL $MYSQL_VERSION (Oracle el9 aarch64 RPMs, bound to localhost)"
# The generic aarch64 tarball is ~1 GB (debug build + tests); the RPMs are ~70 MB.
# They are unpacked with deploy/pi/rpm-extract.py (needs Python >= 3.14 for zstd), no rpm tools.
MYSQL_DIR=/opt/mysql/$MYSQL_VERSION
if [[ ! -x $MYSQL_DIR/usr/sbin/mysqld ]]; then
  cd "$WORK"
  rm -f mysql-*-linux-glibc2.28-aarch64.tar.xz
  B=https://repo.mysql.com/yum/mysql-${MYSQL_VERSION%%.*}.$(cut -d. -f2 <<<"$MYSQL_VERSION")-community/el/9/aarch64
  rpms=()
  for p in server client common libs client-plugins icu-data-files; do
    f=mysql-community-$p-$MYSQL_VERSION-1.el9.aarch64.rpm
    # MYSQL_RPM_DIR: optional dir with already downloaded RPMs
    [[ ! -f $f && -n ${MYSQL_RPM_DIR:-} && -f $MYSQL_RPM_DIR/$f ]] && cp "$MYSQL_RPM_DIR/$f" .
    [[ -f $f ]] || curl -fsSLO "$B/$f"
    rpms+=("$WORK/$f")
  done
  rm -rf "$MYSQL_DIR.tmp"; mkdir -p "$MYSQL_DIR.tmp"
  "$PYPREFIX/bin/python$PYSERIES" "$SCRIPT_DIR/rpm-extract.py" "$MYSQL_DIR.tmp" "${rpms[@]}"
  rm -rf "$MYSQL_DIR"; mv "$MYSQL_DIR.tmp" "$MYSQL_DIR"
fi
ln -sfn "$MYSQL_DIR" /opt/mysql/current
# Debian trixie renamed libaio for 64-bit time_t; the Oracle build wants libaio.so.1
LIBDIR=/usr/lib/aarch64-linux-gnu
[[ -e $LIBDIR/libaio.so.1 ]] || ln -s "$LIBDIR/libaio.so.1t64" "$LIBDIR/libaio.so.1"
for b in mysql mysqldump mysqladmin; do ln -sf "/opt/mysql/current/usr/bin/$b" "/usr/local/bin/$b"; done
id mysql &>/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin mysql
install -d -o mysql -g mysql -m 750 /var/lib/mysql
install -d -o mysql -g mysql -m 750 /var/lib/mysql-files
cat > /etc/my.cnf <<'EOF'
[mysqld]
user = mysql
basedir = /opt/mysql/current/usr
lc_messages_dir = /opt/mysql/current/usr/share/mysql-9.7
character_sets_dir = /opt/mysql/current/usr/share/mysql-9.7/charsets
plugin_dir = /opt/mysql/current/usr/lib64/mysql/plugin
datadir = /var/lib/mysql
socket = /run/mysqld/mysqld.sock
pid-file = /run/mysqld/mysqld.pid
bind-address = 127.0.0.1
mysqlx = OFF
local_infile = 0
secure_file_priv = /var/lib/mysql-files
max_connections = 200
innodb_buffer_pool_size = 256M
performance_schema = OFF
# Durable storage: survive power loss
innodb_flush_log_at_trx_commit = 1
sync_binlog = 1
log_error = /var/lib/mysql/error.log

[client]
socket = /run/mysqld/mysqld.sock
EOF
if [[ ! -d /var/lib/mysql/mysql ]]; then
  /opt/mysql/current/usr/sbin/mysqld --defaults-file=/etc/my.cnf --initialize-insecure --user=mysql
fi
cat > /etc/systemd/system/mysqld.service <<'EOF'
[Unit]
Description=MySQL Server
After=network.target

[Service]
User=mysql
Group=mysql
RuntimeDirectory=mysqld
RuntimeDirectoryMode=0755
ExecStart=/opt/mysql/current/usr/sbin/mysqld --defaults-file=/etc/my.cnf
LimitNOFILE=10000
Restart=on-failure
TimeoutStartSec=300

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now mysqld
for i in $(seq 1 60); do [[ -S /run/mysqld/mysqld.sock ]] && break; sleep 1; done

# Root password + app account (credentials stay on the Pi, readable by root / app only)
if [[ ! -f $ETC/mysql-root.cnf ]]; then
  ROOTPW=$(openssl rand -base64 30 | tr -d '/+=' | head -c 32)
  /opt/mysql/current/usr/bin/mysql -uroot --skip-password \
    -e "ALTER USER 'root'@'localhost' IDENTIFIED BY '$ROOTPW';"
  printf '[client]\nuser=root\npassword=%s\nsocket=/run/mysqld/mysqld.sock\n' "$ROOTPW" > "$ETC/mysql-root.cnf"
  chmod 600 "$ETC/mysql-root.cnf"
fi
if [[ ! -f $ETC/server.env ]]; then
  APPPW=$(openssl rand -base64 30 | tr -d '/+=' | head -c 32)
  /opt/mysql/current/usr/bin/mysql --defaults-extra-file="$ETC/mysql-root.cnf" <<SQL
CREATE DATABASE IF NOT EXISTS pisomky CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS 'pisomky'@'localhost' IDENTIFIED BY '$APPPW';
GRANT ALL ON pisomky.* TO 'pisomky'@'localhost';
-- throwaway databases and users for SQL submissions
GRANT ALL ON \`sqlrun\\_%\`.* TO 'pisomky'@'localhost' WITH GRANT OPTION;
GRANT ALL ON \`sqltpl\\_%\`.* TO 'pisomky'@'localhost';
GRANT CREATE USER, CONNECTION_ADMIN ON *.* TO 'pisomky'@'localhost';
SQL
  cat > "$ETC/server.env" <<EOF
MYSQL_SOCKET=/run/mysqld/mysqld.sock
MYSQL_USER=pisomky
MYSQL_PASSWORD=$APPPW
MYSQL_DATABASE=pisomky
EOF
  chown root:"$APP_USER" "$ETC/server.env"; chmod 640 "$ETC/server.env"
fi
/opt/mysql/current/usr/bin/mysql --defaults-extra-file="$ETC/mysql-root.cnf" -e 'SELECT VERSION();'

# -----------------------------------------------------------------------------
step "isolate $ISOLATE_VERSION"
if [[ "$(isolate --version 2>/dev/null | head -1)" != *"${ISOLATE_VERSION#v}"* ]]; then
  cd "$WORK"; rm -rf isolate
  git clone -q --depth 1 -b "$ISOLATE_VERSION" https://github.com/ioi/isolate.git
  cd isolate
  make isolate isolate-check-environment isolate-cg-keeper default.cf systemd/isolate.service >/dev/null
  make install >/dev/null
fi
# Fixed UID range for sandboxes (60000..60099), 100 boxes is plenty for 30 students
cat > /usr/local/etc/isolate <<'EOF'
box_root = /var/local/lib/isolate
lock_root = /run/isolate/locks
cg_root = auto:/run/isolate/cgroup
first_uid = 60000
first_gid = 60000
num_boxes = 100
restricted_init = 0
EOF
systemctl daemon-reload
systemctl enable isolate.service
if grep -qw memory /sys/fs/cgroup/cgroup.controllers; then
  systemctl restart isolate.service
fi

# -----------------------------------------------------------------------------
step "summary"
echo "node    $(node -v)"
echo "python  $($PYPREFIX/bin/python$PYSERIES -V)"
echo "php     $(php$PHP_SERIES -r 'echo PHP_VERSION;')"
echo "dotnet  $(DOTNET_CLI_TELEMETRY_OPTOUT=1 /opt/dotnet/dotnet --version)"
echo "mysql   $(/opt/mysql/current/usr/sbin/mysqld --version)"
echo "isolate $(isolate --version | head -1)"
if [[ $REBOOT_NEEDED == 1 ]]; then
  echo
  echo ">>> REBOOT NEEDED to enable the memory cgroup controller: sudo reboot"
else
  isolate-check-environment || true
fi

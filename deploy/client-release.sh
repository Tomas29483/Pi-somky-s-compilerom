#!/usr/bin/env bash
# Build, sign and stage a new version of the student app for the Pi:
#   deploy/client-release.sh 0.2.0
#   deploy/pi/deploy.sh                 # publishes it (copies client/release/ to the Pi)
# Student apps update themselves to it on their login screen (client/src-tauri/src/update.rs).
#
# Builds the exe on Linux with cargo-xwin (as in README.md), with the production server address
# and pinned key. Signs it with the update key, whose public half is client/src-tauri/updater.pub.
# The private key stays on this computer (default ~/.config/pisomky/updater.key; keep a backup:
# without it no laptop can be updated and the app has to be reinstalled everywhere).
set -euo pipefail
VERSION=${1:?usage: $0 <version, e.g. 0.2.0>}
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "version must look like 1.2.3"; exit 1; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
KEY=${PISOMKY_SIGNING_KEY:-$HOME/.config/pisomky/updater.key}
TAURI=$ROOT/client/src-tauri
OUT=$ROOT/client/release
[[ -f $KEY ]] || { echo "signing key not found: $KEY"; exit 1; }

# The version is stored twice: tauri.conf.json (what the app reports) and Cargo.toml.
node -e '
  const fs = require("fs"), [conf, v] = process.argv.slice(1);
  const j = JSON.parse(fs.readFileSync(conf, "utf8"));
  const cmp = (a, b) => a.split(".").map(Number).reduce((r, x, i) => r || x - b.split(".").map(Number)[i], 0);
  if (cmp(v, j.version) <= 0) { console.error(`version ${v} is not higher than the current ${j.version}`); process.exit(1); }
  // replace only the version line, keeping the formatting
  fs.writeFileSync(conf, fs.readFileSync(conf, "utf8").replace(/("version":\s*")[^"]*(")/, `$1${v}$2`));
' "$TAURI/tauri.conf.json" "$VERSION"
sed -i "0,/^version = \".*\"/s//version = \"$VERSION\"/" "$TAURI/Cargo.toml"
sed -i "/^name = \"pisomky-client\"/{n;s/^version = \".*\"/version = \"$VERSION\"/}" "$TAURI/Cargo.lock"

# Production build uses the built-in exam address and pin. PISOMKY_SERVER set in the environment
# makes a test build for another address (e.g. a VM through a tunnel): never for the classroom.
if [[ -n ${PISOMKY_SERVER:-} ]]; then
  echo "WARNING: test release for $PISOMKY_SERVER, not for the classroom" >&2
fi
(cd "$ROOT/client" && env -u PISOMKY_SPKI_PIN PATH="$HOME/.cargo/bin:$PATH" \
  npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --no-bundle)
EXE=$TAURI/target/x86_64-pc-windows-msvc/release/pisomky-client.exe

mkdir -p "$OUT"
rm -f "$OUT"/*.exe "$OUT"/*.sig "$OUT"/latest.json
FILE=pisomky-$VERSION.exe
cp "$EXE" "$OUT/$FILE"
(cd "$ROOT/client" && npx tauri signer sign -f "$KEY" -p "" "$OUT/$FILE" >/dev/null)
node -e '
  const fs = require("fs"), crypto = require("crypto"), path = require("path");
  const [dir, file, version] = process.argv.slice(1);
  const data = fs.readFileSync(path.join(dir, file));
  const latest = {
    version, file, size: data.length,
    sha256: crypto.createHash("sha256").update(data).digest("hex"),
    signature: fs.readFileSync(path.join(dir, file + ".sig"), "utf8").trim(),
  };
  fs.writeFileSync(path.join(dir, "latest.json"), JSON.stringify(latest, null, 2) + "\n");
  console.log(`staged ${file}: ${data.length} bytes, sha256 ${latest.sha256}`);
' "$OUT" "$FILE" "$VERSION"
echo "now run deploy/pi/deploy.sh to publish it on the Pi"

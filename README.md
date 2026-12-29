# Písomky s compilerom

In-class coding exams: students write code in a desktop client, a local server (Raspberry Pi)
compiles and tests it in a sandbox. See `AGENTS.md` for the design.

## Layout

```
server/          Node.js server (TypeScript, run directly by Node 26 — no build step)
  src/runner/    isolate sandbox, per-language pipelines (Python, PHP, C#), SQL runner, job queue
  src/http/      REST API (auth, teacher, student) and the student websocket (telemetry, results)
  migrations/    MySQL schema
  test/          unit tests, sandbox smoke test and end-to-end test (run on the Pi)
client/          student client: React + Monaco UI (src/), Tauri 2 / Rust side (src-tauri/)
teacher-ui/      teacher web UI (React + Vite), built into teacher-ui/dist and served by the server at /
shared/src/      code shared by server and clients (telemetry event format, replay reconstruction)
shared/i18n/     translation files (server sends message keys, clients translate)
deploy/pi/       Raspberry Pi provisioning and deployment
question-library/ shared question library (JSON), loaded by the server at start; format in its AGENTS.md
```

## Server setup (Raspberry Pi 5, Debian 13)

From the dev laptop (needs Node 26 and SSH to the Pi as `pisomkar`; the script installs the npm
packages itself when they are missing or out of date):

```bash
deploy/pi/setup.sh
```

It asks for the Pi's address (on its Wi-Fi: from DHCP, so it can change; from the exam network:
always `192.168.10.10`; the last one is remembered in `~/.config/pisomky/setup.conf`, default
`192.168.100.53`) and the SSH user, checks the SSH login
(and offers `ssh-copy-id` if key login does not work yet), then shows a menu:

1. **Full first-time setup**: copies `deploy/pi/` to the Pi and runs `provision.sh`, reboots and
   waits for the Pi if provisioning asks for it and provisions again (so isolate starts), deploys
   the app (`deploy/pi/deploy.sh`) and creates a teacher account.
2. **Provision only** (re-runnable: skips what is installed at the pinned versions).
3. **Deploy / update the app** (`deploy/pi/deploy.sh`; restarts the server, not during an exam).
4. **Create or reset a teacher account** (the password is asked here and sent over SSH's stdin).
5. **Publish a student-app update** (`deploy/client-release.sh <version>`, then deploy).
6. **Show status**: services, the client pin (checked against the one built into the student app,
   `client/src-tauri/src/net.rs`), the teacher URL and its certificate fingerprint.
7. **Change Pi address / re-check SSH**.
8. **Connect the Pi to the internet** (`deploy/pi/wifi.sh`): joins its Wi-Fi to a network with a
   password, with a user name and password (802.1X: school networks, eduroam) or an open one; the
   exam network on the cable keeps working next to it. If it fails, the Pi goes back to its previous
   Wi-Fi. The Pi's address changes with the network, so run this from the exam network
   (`192.168.10.10`) if you can. Networks that need a login on a web page do not work.
   A network that is not in the list can be typed in by name (`o`): a hidden one, or one that is not
   in range, e.g. the school's Wi-Fi while you prepare the Pi at home. That one is only saved, and
   the Pi joins it by itself when it is there. Its name and login cannot be checked beforehand; to
   correct the login, type the same name again.

sudo on the Pi asks for `pisomkar`'s password in each step. One step without the menu:
`deploy/pi/setup.sh --host 192.168.100.60 status` (`setup`, `provision`, `deploy`, `teacher`,
`release`, `status`, `internet`). The same by hand:

```bash
PI=pisomkar@192.168.100.53
ssh $PI rm -rf pisomky-provision; scp -r deploy/pi "$PI:pisomky-provision"   # the whole directory
ssh -t $PI 'sudo bash pisomky-provision/provision.sh'   # if it says REBOOT NEEDED: reboot, run it again
PI=$PI deploy/pi/deploy.sh                        # copies the repo and (re)starts the service
ssh -t $PI 'sudo -u pisomky env -C /srv/pisomky/app/server $(sudo cat /etc/pisomky/server.env | xargs) node src/cli.ts create-teacher ucitel "Meno Učiteľa"'
```

The server has two sides:

- **Student side** (student API + websocket): only on the exam network, `https://192.168.10.10`.
  Its certificate is self-signed; `install-app.sh` prints the public-key hash that the client pins.
- **Teacher side** (web UI + teacher API): on both networks.
  - Internet-connected network (the Pi's Wi-Fi): `https://<Pi's Wi-Fi address>/`, e.g.
    `https://192.168.100.53/` (the firewall redirects 443 there to the teacher listener on 8443).
  - Exam network: `https://192.168.10.10:8443/` (443 on that address is the student side).

  Its own self-signed certificate; `install-app.sh` prints its SHA-256 fingerprint to compare with
  the browser's warning, accepted once per address.

SSH to the Pi works from both networks too. Students on the exam network can therefore reach the
teacher login page and SSH as well: use strong passwords for the teacher accounts and `pisomkar`.

## Development

```bash
npm install
cd server && npm run check && npm test
```

Teacher UI against the Pi, from a laptop on the same network as the Pi's Wi-Fi (the dev server
proxies `/api` to the teacher side, `https://192.168.100.53`; set `API_TARGET` for another address):

```bash
npm run dev -w teacher-ui     # http://localhost:5173
```

`deploy/pi/deploy.sh` builds the UI before copying the repo to the Pi.

### Student client

The student UI runs only inside the app: the server refuses exam requests without the app's live
connection and accepts only code the app recorded (see AGENTS.md "App-only access"). There is no
browser mode; `npm run dev -w client` only serves the UI to `npx tauri dev`.

After upgrading `monaco-editor`, regenerate the trimmed Monaco entry (exam languages only):

```bash
npm run gen:monaco -w client
```

The Windows app is built **on Windows** (Rust with the MSVC toolchain; Node 26). The server
address and the pinned key are compiled in; the defaults are `https://192.168.10.10` and the
current Pi certificate's pin. Override them when the certificate changes:

```powershell
$env:PISOMKY_SPKI_PIN = "<pin printed by install-app.sh>"   # optional
npm install
npm run tauri -w client -- build                            # NSIS installer with offline WebView2
```

The installer lands in `client/src-tauri/target/release/bundle/nsis/` and contains the
offline WebView2 runtime installer, so it installs without internet. Install it on student
laptops before the exam. It installs **per user** (into the student's profile, no admin
rights), so the app can update itself; uninstall an older all-users install first.

### Updating the student app from the Pi

The app checks the Pi for a newer version on its login screen (never during an exam), downloads
it over the pinned connection, checks its signature and restarts into it. To publish a version:

```bash
deploy/client-release.sh 0.2.0     # bumps the version, builds and signs the exe into client/release/
deploy/pi/deploy.sh                # copies it to the Pi; laptops update at their next start
```

Updates are signed with a key kept on the computer that makes releases
(`~/.config/pisomky/updater.key`, made by `npx tauri signer generate`; **back it up**). Its public
half, `client/src-tauri/updater.pub`, is built into the app, so the app accepts no exe the key did
not sign, even from the Pi. Losing the key means reinstalling the app on every laptop with a new
`updater.pub`.

A release build runs on its own Windows desktop (kiosk mode, like Safe Exam Browser): when it
starts, the screen switches to a desktop with only the exam client on it, and quitting the
client switches back. Debug builds stay on the normal desktop unless `PISOMKY_KIOSK=1` is set.
If the client crashes, the reason is in `%TEMP%\pisomky-client-crash.log`.

The exe alone (no installer) can also be cross-compiled on Linux with cargo-xwin:

```bash
XWIN_ACCEPT_LICENSE=1 npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --no-bundle
```

For a debug build on Windows (`npm run tauri -w client -- dev`) the server address can be
changed at run time with `PISOMKY_SERVER` (for example `https://127.0.0.1:8443` through the
tunnel); release builds ignore it. The pin always applies.

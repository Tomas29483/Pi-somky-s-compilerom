// All settings come from the environment (systemd EnvironmentFile=/etc/pisomky/server.env).
import { fileURLToPath } from 'node:url';

const env = process.env;

function str(name: string, def?: string): string {
  const v = env[name] ?? def;
  if (v === undefined) throw new Error(`missing env ${name}`);
  return v;
}
function int(name: string, def: number): number {
  const v = env[name];
  return v === undefined ? def : Number.parseInt(v, 10);
}

export const config = {
  // Two listeners (see AGENTS.md "Network"):
  // - student side: student API + websocket, on the exam-network address only (never 0.0.0.0);
  //   its certificate is pinned in the client
  // - teacher side: teacher UI + API, for both networks. Bound to every address because the
  //   internet side gets its address by DHCP; the firewall redirects 443 on the internet-side
  //   interface to this port (https://<Wi-Fi address>/) and accepts the port itself only from
  //   the exam network (https://192.168.10.10:8443/; the student side owns 443 there).
  host: str('HOST', '192.168.10.10'),
  port: int('PORT', 443),
  tlsCert: str('TLS_CERT', '/etc/pisomky/tls/server.crt'),
  tlsKey: str('TLS_KEY', '/etc/pisomky/tls/server.key'),
  teacherHost: str('TEACHER_HOST', '0.0.0.0'),
  teacherPort: int('TEACHER_PORT', 8443),
  teacherTlsCert: str('TEACHER_TLS_CERT', '/etc/pisomky/tls/teacher.crt'),
  teacherTlsKey: str('TEACHER_TLS_KEY', '/etc/pisomky/tls/teacher.key'),
  /** set TLS=0 only for local development behind an SSH tunnel */
  tls: str('TLS', '1') !== '0',

  mysql: {
    socketPath: str('MYSQL_SOCKET', '/run/mysqld/mysqld.sock'),
    user: str('MYSQL_USER', 'pisomky'),
    password: str('MYSQL_PASSWORD', ''),
    database: str('MYSQL_DATABASE', 'pisomky'),
  },

  /** built teacher web UI (npm run build -w teacher-ui); served at / on the teacher side */
  uiDir: str('UI_DIR', fileURLToPath(new URL('../../teacher-ui/dist/', import.meta.url))),

  /** published student-app releases (deploy/client-release.sh): latest.json + the exe */
  clientReleaseDir: str('CLIENT_RELEASE_DIR', fileURLToPath(new URL('../../client/release/', import.meta.url))),

  /** shared question library files (question-library/AGENTS.md), loaded at every start */
  libraryDir: str('LIBRARY_DIR', fileURLToPath(new URL('../../question-library/', import.meta.url))),

  stateDir: str('STATE_DIR', '/var/lib/pisomky'),
  isolateBin: str('ISOLATE_BIN', '/usr/local/bin/isolate'),
  /** boxes used concurrently; the Pi 5 has 4 cores */
  runnerConcurrency: int('RUNNER_CONCURRENCY', 3),
  /**
   * Boxes for interactive console runs (the student types the program's input while it runs).
   * Separate from the grading boxes, so programs waiting for input never hold up grading; their
   * box IDs follow the grading ones.
   */
  terminalConcurrency: int('TERMINAL_CONCURRENCY', 12),
  /** how long an interactive run may wait for input / run in total, s */
  terminalWallSec: int('TERMINAL_WALL_SEC', 300),
  firstBoxId: int('FIRST_BOX_ID', 0),
  sqlConcurrency: int('SQL_CONCURRENCY', 4),
  sqlTimeoutMs: int('SQL_TIMEOUT_MS', 3000),

  pythonBin: str('PYTHON_BIN', '/opt/python/3.15.3/bin/python3.15'),
  phpBin: str('PHP_BIN', '/usr/bin/php8.6'),
  dotnetRoot: str('DOTNET_ROOT', '/opt/dotnet'),

  /** heartbeat interval expected from clients, ms */
  heartbeatMs: int('HEARTBEAT_MS', 5000),
  /**
   * How long an exam request waits for the app's live connection (right after login, or while
   * the app reconnects) and for the telemetry it refers to, before it is refused, ms.
   */
  liveWaitMs: int('LIVE_WAIT_MS', 5000),
};

export type Config = typeof config;

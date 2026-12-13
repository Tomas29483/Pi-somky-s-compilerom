// End-to-end check against a running server (run on the Pi, it reaches 192.168.10.10 over lo):
//   NODE_EXTRA_CA_CERTS=/etc/pisomky/tls/server.crt TEACHER_USER=... TEACHER_PASS=... node test/e2e.ts
// Creates a throwaway class + exam, logs in as a student, runs/submits code, sends telemetry.
const BASE = process.env.BASE ?? 'https://192.168.10.10';
const WS = BASE.replace(/^http/, 'ws') + '/ws';

async function api(method: string, path: string, token: string | null, body?: unknown) {
  const r = await fetch(BASE + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok && r.status !== 429) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(j)}`);
  return { status: r.status, ...j } as Record<string, any>;
}

function check(cond: unknown, msg: string) {
  if (!cond) { console.error('FAIL', msg); process.exitCode = 1; } else console.log('ok  ', msg);
}

const teacher = (await api('POST', '/api/auth/login', null, {
  role: 'teacher', username: process.env.TEACHER_USER, password: process.env.TEACHER_PASS,
})).token as string;

const cls = await api('POST', '/api/teacher/classes', teacher, { name: `E2E ${new Date().toISOString()}` });
const st = (await api('POST', `/api/teacher/classes/${cls.id}/students`, teacher, {
  students: [{ displayName: 'Žofia Testová' }],
})).students[0];
check(st.username.startsWith('zofia.testova'), `student account ${st.username}`);

const exam = await api('POST', '/api/teacher/exams', teacher, {
  classId: cls.id, title: 'E2E', showTestsPanel: true, submitCooldownS: 30,
  tasks: [
    {
      kind: 'code', title: 'Súčet', body: 'Načítaj a, b a vypíš a+b.', language: 'python',
      tests: [
        { input: '1 2\n', expectedOutput: '3\n' },
        { input: '-5 5\n', expectedOutput: '0\n', hint: 'Záporné čísla' },
        { input: '100 1\n', expectedOutput: '101\n', hidden: true },
      ],
    },
    {
      kind: 'code', title: 'SQL', body: 'Mená druhákov.', language: 'sql',
      sqlTemplate: 'CREATE TABLE ziaci (id INT PRIMARY KEY, meno VARCHAR(50), rocnik INT); INSERT INTO ziaci VALUES (1,"Ana",1),(2,"Boris",2);',
      tests: [{ referenceSql: 'SELECT meno FROM ziaci WHERE rocnik = 2' }],
    },
    { kind: 'choice', title: 'Otázka', body: 'Koľko je 2+2?', choices: ['3', '4', '5', '22'], correct: [1] },
  ],
});
await api('POST', `/api/teacher/exams/${exam.id}/open`, teacher);

const login = await api('POST', '/api/auth/login', null, { role: 'student', username: st.username, password: st.password });
const token = login.token as string;
const view = await api('GET', '/api/student/exam', token);
const [pyTask, sqlTask, choiceTask] = view.tasks;
check(view.tasks.length === 3 && !('correct' in choiceTask), 'student exam view hides answers');

// websocket: results are pushed, telemetry is acked
const results = new Map<number, any>();
const ws = new WebSocket(WS);
const acks: number[] = [];
await new Promise<void>((res, rej) => {
  ws.onerror = () => rej(new Error('ws error'));
  ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token }));
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.t === 'ready') res();
    if (m.t === 'job') results.set(m.submissionId, m.result);
    if (m.t === 'ack') acks.push(m.upTo);
  };
});
const waitFor = async (id: number) => {
  for (let i = 0; i < 600 && !results.has(id); i++) await new Promise((r) => setTimeout(r, 100));
  return results.get(id);
};

const run = await api('POST', `/api/student/tasks/${pyTask.id}/run`, token, { code: 'print(sum(map(int, input().split())))', stdin: '20 22\n' });
const runRes = await waitFor(run.submissionId);
check(runRes?.stdout === '42\n', `run on own input -> ${JSON.stringify(runRes?.stdout)}`);

const sub = await api('POST', `/api/student/tasks/${pyTask.id}/submit`, token, { code: 'a,b=map(int,input().split())\nprint(a+b if a>0 else 1)' });
const subRes = await waitFor(sub.submissionId);
check(subRes?.passed === 1 && subRes?.total === 2, `grade uses visible tests only -> ${subRes?.passed}/${subRes?.total}`);
check(subRes?.hints?.[0] === 'Záporné čísla', 'hint for failed test');
check(!JSON.stringify(subRes).includes('-5 5'), 'test input not leaked');

const again = await api('POST', `/api/student/tasks/${pyTask.id}/submit`, token, { code: 'print(1)' });
check(again.status === 429 && again.error.key === 'error.submit.cooldown', 'submit cooldown');

const sqlSub = await api('POST', `/api/student/tasks/${sqlTask.id}/submit`, token, { code: 'SELECT meno FROM ziaci WHERE rocnik >= 2' });
const sqlRes = await waitFor(sqlSub.submissionId);
check(sqlRes?.passed === 1, `sql graded -> ${JSON.stringify(sqlRes)}`);

await api('PUT', `/api/student/tasks/${choiceTask.id}/answer`, token, { answer: [1] });

ws.send(JSON.stringify({ t: 'events', events: [
  { seq: 1, type: 'edit', ts: Date.now(), taskId: pyTask.id, data: { c: [[0, 0, 'p']] } },
  { seq: 2, type: 'paste_blocked', ts: Date.now(), taskId: pyTask.id, data: { len: 120 } },
] }));
for (let i = 0; i < 50 && !acks.includes(2); i++) await new Promise((r) => setTimeout(r, 100));
check(acks.includes(2), 'telemetry acked');

// single session: a second login revokes the first socket
const closed = new Promise<number>((res) => { ws.onclose = (e) => res(e.code); });
await api('POST', '/api/auth/login', null, { role: 'student', username: st.username, password: st.password });
check((await closed) === 4001, 'old session kicked on second login');
const stale = await fetch(BASE + '/api/student/exam', { headers: { authorization: `Bearer ${token}` } });
check(stale.status === 401, 'old token rejected');

const flags = await (await fetch(`${BASE}/api/teacher/exams/${exam.id}/flags`, { headers: { authorization: `Bearer ${teacher}` } })).json();
check(flags.some((f: any) => f.type === 'session_replaced'), `second login flagged (${flags.map((f: any) => f.type).join(',')})`);
check(flags.some((f: any) => f.type === 'paste_blocked') && !flags.some((f: any) => f.type === 'malformed_event'), 'telemetry analyzed, no malformed events');

// teacher views used by the web UI
const tget = async (path: string) => {
  const r = await fetch(`${BASE}/api/teacher/exams/${exam.id}${path}`, { headers: { authorization: `Bearer ${teacher}` } });
  if (!r.ok) throw new Error(`GET ${path} -> ${r.status}`);
  return r.json();
};
const ov = await tget('/overview');
const me = ov.find((r: any) => r.username === st.username);
check(me && me.flags.count >= 2 && me.tasks[pyTask.id]?.grades >= 1, 'overview shows progress and flags');
const ex = await tget('');
check(ex.tasks.length === 3 && Array.isArray(ex.tasks[0].tests) && ex.status === 'open', 'exam in editor format');
const res = await tget('/results');
check(res.rows.length >= 1 && res.maxPoints > 0, 'results computed');
const tel = await tget(`/students/${me.id}/telemetry`);
check(tel.length >= 2, 'telemetry for replay');
const ui = await fetch(BASE + '/');
check(ui.ok && (await ui.text()).includes('<div id="root">') && !!ui.headers.get('content-security-policy'), 'teacher UI served with CSP');

await api('POST', `/api/teacher/exams/${exam.id}/close`, teacher);
console.log('done; exam', exam.id);

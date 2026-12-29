// Reads a school's classes and students from EduPage with a teacher's EduPage login, to create
// class lists here. EduPage has no public API; this follows the web login the EduPage site itself
// uses (as the open-source edupage-api library does):
//   GET  https://<school>.edupage.org/login/?cmd=MainLogin      -> "csrftoken":"..." in the page
//   POST https://<school>.edupage.org/login/edubarLogin.php     csrfauth, username, password
//   -> redirects to the user's home page, whose `userhome({...});` call carries the school data
//      (dbi.classes, dbi.students), as far as the logged-in teacher may see it.
// The password is used for this one login and never stored. Needs the Pi's internet side.
import { ApiError } from './http/app.ts';

export interface EduClass { id: string; name: string; students: { id: string; firstName: string; lastName: string; name: string }[] }

const UA = 'Mozilla/5.0 (X11; Linux aarch64) Pisomky/1.0';
const TIMEOUT_MS = 20_000;

/** Only EduPage itself is ever contacted (redirects included). */
function edupageUrl(u: string): URL {
  const url = new URL(u);
  if (url.protocol !== 'https:' || !/^[a-z0-9-]{1,63}\.edupage\.org$/i.test(url.hostname)) throw new ApiError(502, 'error.edupage.unexpected');
  return url;
}

class Browser {
  private cookies = new Map<string, string>();

  private take(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const kv = c.split(';', 1)[0]!;
      const i = kv.indexOf('=');
      if (i <= 0) continue;
      const name = kv.slice(0, i).trim();
      const value = kv.slice(i + 1).trim();
      if (!value || value === 'deleted') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  /** Request with cookies, following redirects by hand (cookies are set on the way). */
  async go(url: string, init: { method?: string; form?: Record<string, string> } = {}): Promise<{ url: string; text: string }> {
    let u = edupageUrl(url);
    let method = init.method ?? 'GET';
    let body: string | undefined = init.form ? new URLSearchParams(init.form).toString() : undefined;
    for (let hop = 0; hop < 10; hop++) {
      let res: Response;
      try {
        res = await fetch(u, {
          method,
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            'user-agent': UA,
            accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
            ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
            ...(body !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
          },
          body,
        });
      } catch {
        throw new ApiError(502, 'error.edupage.unreachable');
      }
      this.take(res);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        u = edupageUrl(new URL(loc, u).href);
        method = 'GET';
        body = undefined;
        continue;
      }
      return { url: u.href, text: await res.text() };
    }
    throw new ApiError(502, 'error.edupage.unexpected');
  }
}

/** The JSON argument of `userhome(...)` in the home page (as edupage-api parses it). */
export function parseUserhome(html: string): any {
  const start = html.indexOf('userhome(');
  if (start < 0) return null;
  const rest = html.slice(start + 'userhome('.length);
  const last = rest.lastIndexOf(');');
  const cut = last > 0 ? rest.lastIndexOf(');', last - 1) : -1;
  const json = (cut >= 0 ? rest.slice(0, cut) : rest.slice(0, Math.max(0, last))).replace(/[\t\n\r]/g, '');
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** Classes with their students from the `dbi` part of the login data. Students who left are skipped. */
export function classesFromDbi(dbi: any, today = new Date().toISOString().slice(0, 10)): EduClass[] {
  const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
  const classes = new Map<string, EduClass>();
  for (const [id, c] of Object.entries(obj(dbi?.classes))) {
    const name = String(c?.name ?? c?.short ?? '').trim();
    if (name) classes.set(String(id), { id: String(id), name, students: [] });
  }
  for (const [id, s] of Object.entries(obj(dbi?.students))) {
    const firstName = String(s?.firstname ?? '').trim();
    const lastName = String(s?.lastname ?? '').trim();
    if (!firstName && !lastName) continue;
    if (typeof s?.dateto === 'string' && s.dateto && s.dateto < today) continue;
    if (s?.isOut === true || s?.isOut === 1) continue;
    const c = classes.get(String(s?.classid ?? ''));
    if (!c) continue;
    c.students.push({ id: String(id), firstName, lastName, name: `${firstName} ${lastName}`.trim() });
  }
  const coll = new Intl.Collator('sk');
  const out = [...classes.values()].filter((c) => c.students.length);
  for (const c of out) c.students.sort((a, b) => coll.compare(a.lastName, b.lastName) || coll.compare(a.firstName, b.firstName));
  return out.sort((a, b) => coll.compare(a.name, b.name));
}

export async function fetchEdupageClasses(school: string, username: string, password: string): Promise<{ school: string; classes: EduClass[] }> {
  const sub = school.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.edupage\.org.*$/, '');
  if (!/^[a-z0-9-]{1,63}$/.test(sub)) throw new ApiError(400, 'error.edupage.bad_school');
  const b = new Browser();
  const page = await b.go(`https://${sub}.edupage.org/login/?cmd=MainLogin`);
  const m = /"csrftoken":"([^"]+)"/.exec(page.text) ?? /name="csrfauth" value="([^"]+)"/.exec(page.text);
  if (!m) throw new ApiError(502, 'error.edupage.unexpected');
  const res = await b.go(`https://${sub}.edupage.org/login/edubarLogin.php`, {
    method: 'POST',
    form: { csrfauth: m[1]!, username, password },
  });
  if (/[?&](cap=1|lerr=b43b43)/.test(res.url)) throw new ApiError(400, 'error.edupage.captcha');
  if (/[?&]bad=1/.test(res.url)) throw new ApiError(400, 'error.edupage.bad_credentials');
  if (res.url.includes('twofactor')) throw new ApiError(400, 'error.edupage.two_factor');
  const data = parseUserhome(res.text);
  if (!data?.dbi) throw new ApiError(502, 'error.edupage.unexpected');
  const classes = classesFromDbi(data.dbi);
  if (!classes.length) throw new ApiError(404, 'error.edupage.no_students');
  return { school: new URL(res.url).hostname.split('.')[0]!, classes };
}

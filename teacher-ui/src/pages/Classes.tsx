import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ActionButton, ErrorText, Loading } from '../components/ui.tsx';

interface ClassRow { id: number; name: string; studentCount: number; createdBy: string }
interface Credential { username: string; displayName: string; password: string; className?: string }

/** Classes are shared by all teachers: everyone sees and uses every class. */
export function Classes() {
  const { t } = useTranslation();
  const { data, error, reload } = useLoad(() => get<ClassRow[]>('/teacher/classes'), []);
  const [name, setName] = useState('');
  const [creds, setCreds] = useState<Credential[] | null>(null);
  return (
    <section>
      <h1>{t('teacher.classes.title')}</h1>
      <p className="muted">{t('teacher.classes.shared')}</p>
      {creds && <Slips creds={creds} onClose={() => setCreds(null)} />}
      <form className="row no-print" onSubmit={(e) => e.preventDefault()}>
        <input placeholder={t('teacher.classes.namePlaceholder')} aria-label={t('teacher.classes.name')} value={name} onChange={(e) => setName(e.target.value)} />
        <ActionButton kind="primary" disabled={!name.trim()} onClick={async () => { await post('/teacher/classes', { name }); setName(''); await reload(); }}>
          {t('teacher.classes.create')}
        </ActionButton>
      </form>
      <ErrorText error={error} />
      {!data ? <Loading /> : data.length === 0 ? <p className="muted">{t('teacher.classes.empty')}</p> : (
        <table className="no-print">
          <thead><tr><th>{t('teacher.classes.name')}</th><th className="num">{t('teacher.classes.students')}</th><th>{t('teacher.classes.createdBy')}</th></tr></thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id}>
                <td><a href={`#/classes/${c.id}`}>{c.name}</a></td>
                <td className="num">{c.studentCount}</td>
                <td className="muted">{c.createdBy}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <EdupageImport existing={data ?? []} onImported={async (c) => { setCreds(c); await reload(); }} />
    </section>
  );
}

function Slips({ creds, onClose }: { creds: Credential[]; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="card credentials">
      <div className="row no-print">
        <h2>{t('teacher.students.newCredentials')}</h2>
        <div className="spacer" />
        <button type="button" className="primary" onClick={() => window.print()}>{t('teacher.students.print')}</button>
        <button type="button" onClick={onClose}>{t('teacher.common.close')}</button>
      </div>
      <p className="muted no-print">{creds.length ? t('teacher.students.credentialsOnce') : t('teacher.edupage.nothingNew')}</p>
      <div className="slips">
        {creds.map((c) => (
          <div className="slip" key={c.username}>
            <strong>{c.displayName}</strong>
            {c.className && <div className="slip-class">{c.className}</div>}
            <div>{t('teacher.login.username')}: <code>{c.username}</code></div>
            <div>{t('teacher.login.password')}: <code>{c.password}</code></div>
          </div>
        ))}
      </div>
    </div>
  );
}

interface EduClass { id: string; name: string; students: { id: string; name: string }[] }
const SAVED = 'edupageLogin';

/**
 * Import classes and student names from EduPage. The teacher logs in with their EduPage account;
 * the server reads the school's classes once and forgets the password. School and user name are
 * remembered in this browser.
 */
function EdupageImport({ existing, onImported }: { existing: ClassRow[]; onImported: (c: Credential[]) => Promise<void> }) {
  const { t } = useTranslation();
  const saved = (() => { try { return JSON.parse(localStorage.getItem(SAVED) ?? '{}'); } catch { return {}; } })();
  const [school, setSchool] = useState<string>(saved.school ?? '');
  const [username, setUsername] = useState<string>(saved.username ?? '');
  const [password, setPassword] = useState('');
  const [classes, setClasses] = useState<EduClass[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const have = new Map(existing.map((c) => [c.name.toLowerCase(), c]));

  return (
    <div className="card edupage no-print">
      <h2>{t('teacher.edupage.title')}</h2>
      <p className="muted">{t('teacher.edupage.help')}</p>
      {!classes ? (
        <form className="grid3" onSubmit={(e) => e.preventDefault()} autoComplete="off">
          <label>{t('teacher.edupage.school')}
            <input value={school} placeholder={t('teacher.edupage.schoolPlaceholder')} onChange={(e) => setSchool(e.target.value)} />
          </label>
          <label>{t('teacher.edupage.username')}
            <input value={username} autoComplete="off" onChange={(e) => setUsername(e.target.value)} />
          </label>
          <label>{t('teacher.edupage.password')}
            <input type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div>
            <ActionButton kind="primary" disabled={!school.trim() || !username.trim() || !password} onClick={async () => {
              try {
                const r = await post<{ school: string; classes: EduClass[] }>('/teacher/edupage/classes', { school, username, password });
                localStorage.setItem(SAVED, JSON.stringify({ school: r.school, username }));
                setSchool(r.school);
                setClasses(r.classes);
                setPicked(new Set());
              } finally {
                setPassword('');
              }
            }}>{t('teacher.edupage.load')}</ActionButton>
          </div>
        </form>
      ) : (
        <>
          <div className="row">
            <strong>{t('teacher.edupage.found', { count: classes.length, school })}</strong>
            <div className="spacer" />
            <button type="button" onClick={() => setPicked(new Set(classes.map((c) => c.id)))}>{t('teacher.edupage.all')}</button>
            <button type="button" onClick={() => setPicked(new Set())}>{t('teacher.edupage.none')}</button>
            <button type="button" onClick={() => setClasses(null)}>{t('teacher.edupage.logout')}</button>
          </div>
          <div className="classes-pick">
            {classes.map((c) => {
              const here = have.get(c.name.toLowerCase());
              return (
                <label key={c.id} className="check">
                  <input type="checkbox" checked={picked.has(c.id)} onChange={(e) => setPicked((p) => {
                    const n = new Set(p);
                    if (e.target.checked) n.add(c.id); else n.delete(c.id);
                    return n;
                  })} />
                  {c.name} <span className="muted small">({t('teacher.edupage.students', { count: c.students.length })}{here ? ` · ${t('teacher.edupage.exists')}` : ''})</span>
                </label>
              );
            })}
          </div>
          <p className="muted small">{t('teacher.edupage.mergeHelp')}</p>
          <ActionButton kind="primary" disabled={!picked.size} onClick={async () => {
            const chosen = classes.filter((c) => picked.has(c.id));
            const r = await post<{ classes: { students: Credential[] }[] }>('/teacher/classes/import', {
              classes: chosen.map((c) => ({ name: c.name, students: c.students.map((s) => s.name) })),
            });
            setClasses(null);
            await onImported(r.classes.flatMap((c) => c.students));
          }}>{t('teacher.edupage.import', { count: picked.size })}</ActionButton>
        </>
      )}
    </div>
  );
}

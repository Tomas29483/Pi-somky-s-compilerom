import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ActionButton, ErrorText, Loading, fmtDateTime } from '../components/ui.tsx';

interface Student { id: number; username: string; displayName: string; disabled: number; lastSeen: string | null }
interface Credential { username: string; displayName: string; password: string }

export function ClassDetail({ classId }: { classId: number }) {
  const { t, i18n } = useTranslation();
  const classes = useLoad(() => get<{ id: number; name: string }[]>('/teacher/classes'), []);
  const { data, error, reload } = useLoad(() => get<Student[]>(`/teacher/classes/${classId}/students`), [classId]);
  const [names, setNames] = useState('');
  const [creds, setCreds] = useState<Credential[] | null>(null);
  const cls = classes.data?.find((c) => c.id === classId);

  return (
    <section>
      <p className="crumbs"><a href="#/classes">{t('teacher.nav.classes')}</a> /</p>
      <h1>{cls?.name ?? '…'}</h1>

      {creds && (
        <div className="card credentials">
          <div className="row no-print">
            <h2>{t('teacher.students.newCredentials')}</h2>
            <div className="spacer" />
            <button type="button" className="primary" onClick={() => window.print()}>{t('teacher.students.print')}</button>
            <button type="button" onClick={() => setCreds(null)}>{t('teacher.common.close')}</button>
          </div>
          <p className="muted no-print">{t('teacher.students.credentialsOnce')}</p>
          <div className="slips">
            {creds.map((c) => (
              <div className="slip" key={c.username}>
                <strong>{c.displayName}</strong>
                <div>{t('teacher.login.username')}: <code>{c.username}</code></div>
                <div>{t('teacher.login.password')}: <code>{c.password}</code></div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card no-print">
        <h2>{t('teacher.students.add')}</h2>
        <p className="muted">{t('teacher.students.addHelp')}</p>
        <textarea rows={6} value={names} onChange={(e) => setNames(e.target.value)} aria-label={t('teacher.students.add')} />
        <ActionButton
          kind="primary"
          disabled={!names.trim()}
          onClick={async () => {
            const students = names.split('\n').map((s) => s.trim()).filter(Boolean).map((displayName) => ({ displayName }));
            const r = await post<{ students: Credential[] }>(`/teacher/classes/${classId}/students`, { students });
            setCreds(r.students);
            setNames('');
            await reload();
          }}
        >
          {t('teacher.students.create')}
        </ActionButton>
      </div>

      <ErrorText error={error} />
      {!data ? <Loading /> : data.length === 0 ? <p className="muted">{t('teacher.students.empty')}</p> : (
        <table className="no-print">
          <thead>
            <tr>
              <th>{t('teacher.students.name')}</th>
              <th>{t('teacher.login.username')}</th>
              <th>{t('teacher.students.lastSeen')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.id}>
                <td>{s.displayName}</td>
                <td><code>{s.username}</code></td>
                <td>{fmtDateTime(s.lastSeen, i18n.language)}</td>
                <td className="actions">
                  <ActionButton
                    confirm={t('teacher.students.resetConfirm', { name: s.displayName })}
                    onClick={async () => {
                      const r = await post<{ password: string }>(`/teacher/students/${s.id}/reset-password`);
                      setCreds([{ username: s.username, displayName: s.displayName, password: r.password }]);
                    }}
                  >
                    {t('teacher.students.resetPassword')}
                  </ActionButton>
                  <ActionButton
                    confirm={t('teacher.students.logoutConfirm', { name: s.displayName })}
                    onClick={() => post(`/teacher/students/${s.id}/logout`)}
                  >
                    {t('teacher.students.logout')}
                  </ActionButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

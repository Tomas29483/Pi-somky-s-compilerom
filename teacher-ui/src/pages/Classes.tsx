import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ActionButton, ErrorText, Loading } from '../components/ui.tsx';

interface ClassRow { id: number; name: string; studentCount: number }

export function Classes() {
  const { t } = useTranslation();
  const { data, error, reload } = useLoad(() => get<ClassRow[]>('/teacher/classes'), []);
  const [name, setName] = useState('');
  return (
    <section>
      <h1>{t('teacher.classes.title')}</h1>
      <form className="row" onSubmit={(e) => e.preventDefault()}>
        <input placeholder={t('teacher.classes.namePlaceholder')} aria-label={t('teacher.classes.name')} value={name} onChange={(e) => setName(e.target.value)} />
        <ActionButton kind="primary" disabled={!name.trim()} onClick={async () => { await post('/teacher/classes', { name }); setName(''); await reload(); }}>
          {t('teacher.classes.create')}
        </ActionButton>
      </form>
      <ErrorText error={error} />
      {!data ? <Loading /> : data.length === 0 ? <p className="muted">{t('teacher.classes.empty')}</p> : (
        <table>
          <thead><tr><th>{t('teacher.classes.name')}</th><th className="num">{t('teacher.classes.students')}</th></tr></thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id}>
                <td><a href={`#/classes/${c.id}`}>{c.name}</a></td>
                <td className="num">{c.studentCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

import { useTranslation } from 'react-i18next';
import { get, post, del } from '../api.ts';
import { go } from '../router.ts';
import { useLoad } from '../hooks.ts';
import { ActionButton, ErrorText, Loading, fmtDateTime } from '../components/ui.tsx';

interface ExamRow { id: number; title: string; status: 'draft' | 'open' | 'closed'; className: string; openedAt: string | null; closedAt: string | null }

export function Exams() {
  const { t, i18n } = useTranslation();
  const { data, error, reload } = useLoad(() => get<ExamRow[]>('/teacher/exams'), [], 10_000);
  return (
    <section>
      <div className="row">
        <h1>{t('teacher.exams.title')}</h1>
        <div className="spacer" />
        <a className="button primary" href="#/exams/new">{t('teacher.exams.new')}</a>
      </div>
      <ErrorText error={error} />
      {!data ? <Loading /> : data.length === 0 ? <p className="muted">{t('teacher.exams.empty')}</p> : (
        <table>
          <thead>
            <tr>
              <th>{t('teacher.exams.name')}</th>
              <th>{t('teacher.exams.class')}</th>
              <th>{t('teacher.exams.status')}</th>
              <th>{t('teacher.exams.opened')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.map((e) => (
              <tr key={e.id}>
                <td><a href={e.status === 'draft' ? `#/exams/${e.id}/edit` : `#/exams/${e.id}`}>{e.title}</a></td>
                <td>{e.className}</td>
                <td><span className={`badge ${e.status}`}>{t(`teacher.exams.statuses.${e.status}`)}</span></td>
                <td>{fmtDateTime(e.openedAt, i18n.language)}</td>
                <td className="actions">
                  {e.status !== 'draft' && <a href={`#/exams/${e.id}`}>{t('teacher.exams.live')}</a>}
                  {e.status !== 'draft' && <a href={`#/exams/${e.id}/results`}>{t('teacher.exams.results')}</a>}
                  <a href={`#/exams/${e.id}/edit`}>{e.status === 'draft' ? t('teacher.common.edit') : t('teacher.common.view')}</a>
                  <ActionButton onClick={async () => { const r = await post<{ id: number }>(`/teacher/exams/${e.id}/copy`); go(`exams/${r.id}/edit`); }}>
                    {t('teacher.exams.copy')}
                  </ActionButton>
                  {e.status !== 'open' && (
                    <ActionButton kind="danger" confirm={t('teacher.exams.deleteConfirm', { title: e.title })} onClick={async () => { await del(`/teacher/exams/${e.id}`); await reload(); }}>
                      {t('teacher.common.delete')}
                    </ActionButton>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ActionButton, ErrorText, Loading, SeverityDot, fmtTime } from '../components/ui.tsx';
import { FlagDetails, FlagGroups, type FlagRow } from '../components/flags.tsx';

interface TaskProgress { runs: number; grades: number; best: number | null; total: number | null; final: { passed: number; total: number } | null; answered?: boolean }
interface Row {
  id: number; displayName: string; username: string; online: boolean; lastActivity: number | null; finishedAt: string | null;
  flags: { count: number; maxSeverity: number; score: number }; tasks: Record<string, TaskProgress>;
}
interface ExamInfo { id: number; title: string; status: string; tasks: { id: number; title: string; kind: string }[] }

export function ExamLive({ examId }: { examId: number }) {
  const { t, i18n } = useTranslation();
  const exam = useLoad(() => get<ExamInfo>(`/teacher/exams/${examId}`), [examId], 15_000);
  const rows = useLoad(() => get<Row[]>(`/teacher/exams/${examId}/overview`), [examId], 5000);
  const flags = useLoad(() => get<FlagRow[]>(`/teacher/exams/${examId}/flags`), [examId], 5000);
  const [sort, setSort] = useState<'name' | 'flags'>('flags');
  const [filter, setFilter] = useState<number | null>(null);

  const sorted = useMemo(() => {
    const r = [...(rows.data ?? [])];
    if (sort === 'flags') r.sort((a, b) => b.flags.score - a.flags.score || a.displayName.localeCompare(b.displayName, i18n.language));
    else r.sort((a, b) => a.displayName.localeCompare(b.displayName, i18n.language));
    return r;
  }, [rows.data, sort, i18n.language]);

  if (exam.error) return <ErrorText error={exam.error} />;
  if (!exam.data) return <Loading />;
  const e = exam.data;
  const onlineCount = rows.data?.filter((r) => r.online).length ?? 0;
  const shownFlags = (flags.data ?? []).filter((f) => filter === null || f.studentId === filter);
  const filterName = filter === null ? null : rows.data?.find((r) => r.id === filter)?.displayName ?? null;

  return (
    <section>
      <p className="crumbs"><a href="#/exams">{t('teacher.nav.exams')}</a> /</p>
      <div className="row">
        <h1>{e.title}</h1>
        <span className={`badge ${e.status}`}>{t(`teacher.exams.statuses.${e.status}`)}</span>
        <div className="spacer" />
        <a href={`#/exams/${examId}/results`}>{t('teacher.exams.results')}</a>
        {e.status === 'open' && (
          <ActionButton kind="danger" confirm={t('teacher.exams.closeConfirm')} onClick={async () => { await post(`/teacher/exams/${examId}/close`); await exam.reload(); }}>
            {t('teacher.exams.close')}
          </ActionButton>
        )}
        {e.status === 'draft' && (
          <ActionButton kind="primary" confirm={t('teacher.exams.openConfirm')} onClick={async () => { await post(`/teacher/exams/${examId}/open`); await exam.reload(); }}>
            {t('teacher.exams.open')}
          </ActionButton>
        )}
      </div>
      <p className="muted">{t('teacher.live.online', { count: onlineCount, total: rows.data?.length ?? 0 })}</p>
      <ErrorText error={rows.error} />

      <div className="live">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <button type="button" className="link" onClick={() => setSort('name')} aria-pressed={sort === 'name'}>{t('teacher.students.name')}</button>
                </th>
                <th>
                  <button type="button" className="link" onClick={() => setSort('flags')} aria-pressed={sort === 'flags'}>{t('teacher.live.flags')}</button>
                </th>
                {e.tasks.map((task, i) => <th key={task.id} className="num" title={task.title}>{i + 1}</th>)}
                <th />
              </tr>
            </thead>
            <tbody>
              {!rows.data ? null : sorted.map((r) => (
                <tr key={r.id} className={filter === r.id ? 'selected' : ''}>
                  <td>
                    <span className={`online ${r.online ? 'on' : ''}`} title={r.online ? t('teacher.live.isOnline') : t('teacher.live.isOffline')} />
                    {r.displayName}
                    {r.finishedAt && (
                      <>
                        {' '}<span className="badge closed" title={t('teacher.live.finishedHelp')}>{t('teacher.live.finished', { time: fmtTime(r.finishedAt, i18n.language) })}</span>
                        {e.status === 'open' && (
                          <ActionButton kind="plain" confirm={t('teacher.live.unfinishConfirm', { name: r.displayName })}
                            onClick={async () => { await post(`/teacher/exams/${examId}/students/${r.id}/unfinish`); await rows.reload(); }}>
                            {t('teacher.live.unfinish')}
                          </ActionButton>
                        )}
                      </>
                    )}
                    {!r.finishedAt && r.online && r.lastActivity && Date.now() - r.lastActivity > 20_000 && (
                      <span className="muted small"> · {t('teacher.live.quietSince', { time: fmtTime(r.lastActivity, i18n.language) })}</span>
                    )}
                  </td>
                  <td>
                    <button type="button" className="link" onClick={() => setFilter(filter === r.id ? null : r.id)}>
                      <SeverityDot level={r.flags.maxSeverity} /> {r.flags.count}
                    </button>
                  </td>
                  {e.tasks.map((task) => {
                    const p = r.tasks[task.id];
                    let cell = '—';
                    if (task.kind !== 'code') cell = p?.answered ? '✓' : '—';
                    else if (p?.final) cell = `${p.final.passed}/${p.final.total}`;
                    else if (p?.best !== null && p?.best !== undefined) cell = p.total ? `${p.best}/${p.total}` : '✗';
                    else if (p?.runs) cell = '…';
                    return (
                      <td key={task.id} className="num" title={p ? t('teacher.live.taskCell', { runs: p.runs, grades: p.grades }) : ''}>
                        {cell}
                      </td>
                    );
                  })}
                  <td><a href={`#/exams/${examId}/students/${r.id}`}>{t('teacher.live.replay')}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">{t('teacher.live.legend')}</p>
        </div>

        <aside className="card flags-feed">
          <div className="row">
            <h2>{t('teacher.live.flagFeed')}</h2>
            {filter !== null && <button type="button" className="link" onClick={() => setFilter(null)}>{t('teacher.live.showAll')}</button>}
          </div>
          {filterName && <p className="small">{t('teacher.live.flagsOf', { name: filterName })}</p>}
          <p className="muted small">{t('teacher.flags.disclaimer')}</p>
          <FlagGroups
            flags={shownFlags}
            perStudent={filter === null}
            renderItem={(f) => (
              <>
                <SeverityDot level={f.severity} />
                <span className="muted small">{fmtTime(f.at, i18n.language)}</span>{' '}
                {filter === null && <><a href={`#/exams/${examId}/students/${f.studentId}`}>{f.displayName}</a>{' — '}</>}
                {t(`flag.${f.type}`, { defaultValue: f.type })} <FlagDetails f={f} />
              </>
            )}
          />
        </aside>
      </div>
    </section>
  );
}

import { useTranslation } from 'react-i18next';
import { get } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ErrorText, Loading } from '../components/ui.tsx';

interface ResultsData {
  maxPoints: number;
  tasks: { id: number; title: string; points: number; kind: string }[];
  rows: { student: { id: number; displayName: string; username: string }; total: number; tasks: { taskId: number; score: number; detail: any }[] }[];
}

export function Results({ examId }: { examId: number }) {
  const { t, i18n } = useTranslation();
  const exam = useLoad(() => get<{ title: string; status: string }>(`/teacher/exams/${examId}`), [examId]);
  const { data, error } = useLoad(() => get<ResultsData>(`/teacher/exams/${examId}/results`), [examId], 10_000);
  const nf = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });

  const csv = () => {
    if (!data) return;
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const head = [t('teacher.students.name'), t('teacher.login.username'), ...data.tasks.map((x, i) => `${i + 1}. ${x.title}`), t('teacher.results.total')];
    const lines = data.rows.map((r) => [r.student.displayName, r.student.username, ...r.tasks.map((x) => nf.format(x.score)), nf.format(r.total)]);
    const sep = i18n.language === 'sk' ? ';' : ',';
    const text = [head, ...lines].map((l) => l.map((c) => esc(String(c))).join(sep)).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv' }));
    a.download = `${exam.data?.title ?? 'results'}.csv`;
    a.click();
  };

  const cell = (detail: any, kind: string) => {
    if (!detail) return <span className="muted">—</span>;
    if (detail.pending) return <span className="muted">{t('teacher.results.pending')}</span>;
    if (kind === 'code') return detail.total !== undefined
      ? <span className="muted small">{detail.passed}/{detail.total}</span>
      : <span className="muted small">{t(`teacher.results.phase.${detail.phase}`, { defaultValue: detail.phase })}</span>;
    return <span className={detail.ok ? 'ok' : 'bad'}>{detail.ok ? '✓' : '✗'}</span>;
  };

  return (
    <section>
      <p className="crumbs"><a href="#/exams">{t('teacher.nav.exams')}</a> / <a href={`#/exams/${examId}`}>{exam.data?.title}</a> /</p>
      <div className="row">
        <h1>{t('teacher.exams.results')}</h1>
        <div className="spacer" />
        <button type="button" onClick={csv} disabled={!data}>{t('teacher.results.exportCsv')}</button>
      </div>
      {exam.data?.status === 'open' && <p className="notice">{t('teacher.results.openNotice')}</p>}
      <ErrorText error={error} />
      {!data ? <Loading /> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('teacher.students.name')}</th>
                {data.tasks.map((x, i) => <th key={x.id} className="num" title={x.title}>{i + 1}<div className="muted small">{nf.format(x.points)}</div></th>)}
                <th className="num">{t('teacher.results.total')}<div className="muted small">{nf.format(data.maxPoints)}</div></th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.student.id}>
                  <td><a href={`#/exams/${examId}/students/${r.student.id}`}>{r.student.displayName}</a></td>
                  {r.tasks.map((x, i) => (
                    <td key={x.taskId} className="num">{nf.format(x.score)} {cell(x.detail, data.tasks[i]!.kind)}</td>
                  ))}
                  <td className="num"><strong>{nf.format(r.total)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

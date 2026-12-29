// The shared question library: a filterable list used by the Library page and by "Add from
// library" in the exam editor.
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { get } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { ErrorText, Loading } from './ui.tsx';

export interface LibraryItem {
  id: number;
  source: string | null;
  kind: 'code' | 'choice' | 'fill';
  language: 'python' | 'php' | 'csharp' | 'sql' | null;
  title: string;
  topic: string | null;
  tags: string[];
  /** the task in the exam editor's format */
  task: any;
  createdBy: string | null;
  mine: boolean;
}

export function useLibrary() {
  return useLoad(() => get<LibraryItem[]>('/teacher/library'), []);
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

export function LibraryList({ items, actions }: { items: LibraryItem[]; actions: (q: LibraryItem) => ReactNode }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [lang, setLang] = useState('');
  const [topic, setTopic] = useState('');
  const topics = useMemo(() => [...new Set(items.map((x) => x.topic).filter(Boolean) as string[])].sort(), [items]);
  const needle = q.trim().toLowerCase();
  const shown = items.filter((x) =>
    (!kind || x.kind === kind) && (!lang || x.language === lang) && (!topic || x.topic === topic)
    && (!needle || `${x.title} ${x.topic ?? ''} ${x.tags.join(' ')} ${x.task?.body ?? ''}`.toLowerCase().includes(needle)));

  return (
    <div className="library">
      <div className="row filters">
        <input className="grow" type="search" placeholder={t('teacher.library.search')} aria-label={t('teacher.library.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label={t('teacher.library.kind')} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">{t('teacher.library.allKinds')}</option>
          {(['code', 'choice', 'fill'] as const).map((k) => <option key={k} value={k}>{t(`teacher.editor.kinds.${k}`)}</option>)}
        </select>
        <select aria-label={t('teacher.editor.language')} value={lang} onChange={(e) => setLang(e.target.value)}>
          <option value="">{t('teacher.library.allLanguages')}</option>
          {(['python', 'php', 'csharp', 'sql'] as const).map((l) => <option key={l} value={l}>{t(`teacher.languages.${l}`)}</option>)}
        </select>
        {topics.length > 0 && (
          <select aria-label={t('teacher.library.topic')} value={topic} onChange={(e) => setTopic(e.target.value)}>
            <option value="">{t('teacher.library.allTopics')}</option>
            {topics.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        )}
      </div>
      <p className="muted small">{t('teacher.library.count', { count: shown.length, total: items.length })}</p>
      {shown.length === 0 ? <p className="muted">{t('teacher.library.none')}</p> : (
        <ul className="library-list">
          {shown.map((x) => (
            <li key={x.id}>
              <details>
                <summary>
                  <span className="lib-title">{x.title}</span>
                  <span className="tag">{t(`teacher.editor.kinds.${x.kind}`)}</span>
                  {x.language && <span className="tag">{t(`teacher.languages.${x.language}`)}</span>}
                  {x.topic && <span className="muted small">{x.topic}</span>}
                  {x.tags.map((g) => <span key={g} className="tag light">{g}</span>)}
                  <span className="spacer" />
                  <span className="muted small">{x.source ? t('teacher.library.fromFile') : x.createdBy ?? ''}</span>
                  <span className="lib-actions" onClick={(e) => e.preventDefault()}>{actions(x)}</span>
                </summary>
                <Preview item={x} />
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Preview({ item }: { item: LibraryItem }) {
  const { t } = useTranslation();
  const task = item.task ?? {};
  const tests = (task.tests ?? []) as { hidden: boolean }[];
  return (
    <div className="lib-preview">
      <p className="pre-line">{task.body}</p>
      {item.kind === 'choice' && (
        <ul className="plain">
          {(task.choices ?? []).map((c: string, k: number) => (
            <li key={k} className={(task.correct ?? []).includes(k) ? 'ok' : ''}>{LETTERS[k]}) {c}</li>
          ))}
        </ul>
      )}
      {item.kind === 'fill' && <p className="muted small">{t('teacher.editor.acceptedAnswers')}: {(task.correct ?? []).join(' · ')}</p>}
      {item.kind === 'code' && (
        <p className="muted small">
          {t('teacher.library.testsSummary', { shown: tests.filter((x) => !x.hidden).length, hidden: tests.filter((x) => x.hidden).length })}
          {' · '}{t('teacher.editor.points')}: {task.points}
          {task.referenceSolution ? ` · ${t('teacher.library.hasReference')}` : ''}
        </p>
      )}
      {task.starterCode && <pre className="code small">{task.starterCode}</pre>}
    </div>
  );
}

/** A library question as a new task for the editor (a copy; the library keeps its own). */
export function taskFromLibrary(item: LibraryItem) {
  return structuredClone(item.task);
}

export { ErrorText, Loading };

// Input range of a code task (shared/src/bounds.ts): a table under the instructions in the exam
// editor, and the preview of what students see under the instructions.
import { useTranslation } from 'react-i18next';
import { BOUND_TYPES, MAX_BOUNDS, boundParts, boundProblems, type BoundType, type InputBound } from '../../../shared/src/bounds.ts';

/** The range as students see it (same markup as client/src/components/Bounds.tsx). */
export function BoundsView({ bounds }: { bounds: InputBound[] }) {
  const { t } = useTranslation();
  return (
    <div className="bounds">
      <strong>{t('bounds.title')}</strong> <span className="muted small">{t('bounds.help')}</span>
      <ol>{bounds.map((b, i) => <li key={i}>{t(`bounds.${b.type}`, boundParts(b, t('bounds.decimalMark')))}</li>)}</ol>
    </div>
  );
}

const num = (v: string) => (v.trim() === '' ? Number.NaN : Number(v));
const shown = (v: number) => (Number.isFinite(v) ? v : '');

export function BoundsEditor({ bounds, onChange }: { bounds: InputBound[] | null; onChange: (b: InputBound[] | null) => void }) {
  const { t } = useTranslation();
  const list = bounds ?? [];
  const problems = boundProblems(list);
  const set = (i: number, p: Partial<InputBound>) => onChange(list.map((b, j) => (j === i ? { ...b, ...p } : b)));
  const add = () => {
    const ints = list.filter((b) => b.type === 'int').length;
    // first line usually "n", then the n numbers
    const next: InputBound = !list.length ? { name: 'n', type: 'int', min: 1, max: 100 }
      : ints === 1 && !list.some((b) => b.type === 'list') ? { name: 'cisla', type: 'list', min: -1000, max: 1000, count: list.find((b) => b.type === 'int')!.name }
        : { name: '', type: 'int', min: 1, max: 100 };
    onChange([...list, next]);
  };

  return (
    <div className="bounds-editor">
      <h3>{t('teacher.bounds.title')}</h3>
      <p className="muted small">{t('teacher.bounds.help')}</p>
      {list.length > 0 && (
        <div className="table-wrap">
          <table className="compact">
            <thead>
              <tr>
                <th>#</th><th>{t('teacher.bounds.name')}</th><th>{t('teacher.bounds.type')}</th>
                <th>{t('teacher.bounds.min')}</th><th>{t('teacher.bounds.max')}</th><th>{t('teacher.bounds.count')}</th><th />
              </tr>
            </thead>
            <tbody>
              {list.map((b, i) => {
                const mine = problems.filter((p) => p.index === i);
                const label = t('teacher.bounds.line', { n: i + 1 });
                return (
                  <tr key={i} className={mine.length ? 'has-problem' : ''}>
                    <td>{i + 1}</td>
                    <td><input aria-label={`${label}: ${t('teacher.bounds.name')}`} value={b.name} maxLength={40} size={8} onChange={(e) => set(i, { name: e.target.value })} /></td>
                    <td>
                      <select aria-label={`${label}: ${t('teacher.bounds.type')}`} value={b.type} onChange={(e) => {
                        const type = e.target.value as BoundType;
                        const firstInt = list.slice(0, i).find((x) => x.type === 'int')?.name ?? '10';
                        set(i, { type, count: type === 'list' ? (b.count || firstInt) : null });
                      }}>
                        {BOUND_TYPES.map((x) => <option key={x} value={x}>{t(`bounds.types.${x}`)}</option>)}
                      </select>
                    </td>
                    <td><input type="number" aria-label={`${label}: ${t('teacher.bounds.min')}`} step={b.type === 'decimal' ? 'any' : 1} value={shown(b.min)} onChange={(e) => set(i, { min: num(e.target.value) })} /></td>
                    <td><input type="number" aria-label={`${label}: ${t('teacher.bounds.max')}`} step={b.type === 'decimal' ? 'any' : 1} value={shown(b.max)} onChange={(e) => set(i, { max: num(e.target.value) })} /></td>
                    <td>
                      {b.type === 'list' && (
                        <input aria-label={`${label}: ${t('teacher.bounds.count')}`} value={b.count ?? ''} size={6} placeholder={t('teacher.bounds.countPlaceholder')} onChange={(e) => set(i, { count: e.target.value })} />
                      )}
                    </td>
                    <td>
                      <button type="button" className="danger" aria-label={t('teacher.bounds.remove', { n: i + 1 })}
                        onClick={() => { const rest = list.filter((_, j) => j !== i); onChange(rest.length ? rest : null); }}>×</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {problems.length > 0 && (
        <ul className="bad small" role="alert">
          {problems.map((p, k) => <li key={k}>{t('teacher.bounds.line', { n: p.index + 1 })}: {t(`bounds.problem.${p.key}`)}</li>)}
        </ul>
      )}
      <button type="button" onClick={add} disabled={list.length >= MAX_BOUNDS}>{t('teacher.bounds.add')}</button>
      {list.length > 0 && problems.length === 0 && (
        <div className="bounds-preview">
          <div className="doc-label">{t('teacher.bounds.preview')}</div>
          <BoundsView bounds={list} />
        </div>
      )}
    </div>
  );
}

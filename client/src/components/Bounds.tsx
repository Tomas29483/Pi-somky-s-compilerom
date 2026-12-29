// Input range of a code task, shown under the instructions (set by the teacher, shared/src/bounds.ts).
// Same markup as teacher-ui/src/components/Bounds.tsx (BoundsView), which previews it.
import { useTranslation } from 'react-i18next';
import { boundParts, type InputBound } from '../../../shared/src/bounds.ts';

export function Bounds({ bounds }: { bounds: InputBound[] }) {
  const { t } = useTranslation();
  return (
    <div className="bounds">
      <strong>{t('bounds.title')}</strong> <span className="muted small">{t('bounds.help')}</span>
      <ol>{bounds.map((b, i) => <li key={i}>{t(`bounds.${b.type}`, boundParts(b, t('bounds.decimalMark')))}</li>)}</ol>
    </div>
  );
}

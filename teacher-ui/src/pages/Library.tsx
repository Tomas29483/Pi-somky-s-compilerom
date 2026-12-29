// Question library page: questions shared by all teachers. Import a JSON file of questions (the
// format of question-library/AGENTS.md), browse them, delete your own. Questions are added to an
// exam from the exam editor ("Add from library").
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, post } from '../api.ts';
import { ActionButton, ErrorText, Loading } from '../components/ui.tsx';
import { LibraryList, useLibrary } from '../components/LibraryList.tsx';

export function Library() {
  const { t } = useTranslation();
  const lib = useLibrary();
  const [importErr, setImportErr] = useState<unknown>(null);
  const [imported, setImported] = useState<number | null>(null);

  return (
    <section>
      <div className="row">
        <h1>{t('teacher.library.title')}</h1>
        <div className="spacer" />
        <label className="button primary">{t('teacher.library.import')}
          <input type="file" accept="application/json,.json" hidden onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setImportErr(null);
            setImported(null);
            try {
              const r = await post<{ ids: number[] }>('/teacher/library/import', JSON.parse(await f.text()));
              setImported(r.ids.length);
              await lib.reload();
            } catch (err) {
              setImportErr(err instanceof SyntaxError ? new Error('json') : err);
            }
          }} />
        </label>
      </div>
      <p className="muted">{t('teacher.library.help')}</p>
      {importErr instanceof Error && importErr.message === 'json'
        ? <p className="error" role="alert">{t('teacher.editor.importFailed')}</p>
        : <ErrorText error={importErr} />}
      {imported !== null && <p className="notice" role="status">{t('teacher.library.imported', { count: imported })}</p>}
      <ErrorText error={lib.error} />
      {!lib.data ? <Loading /> : (
        <LibraryList
          items={lib.data}
          actions={(q) => q.mine && (
            <ActionButton kind="danger" confirm={t('teacher.library.deleteConfirm', { title: q.title })}
              onClick={async () => { await del(`/teacher/library/${q.id}`); await lib.reload(); }}>
              {t('teacher.common.delete')}
            </ActionButton>
          )}
        />
      )}
    </section>
  );
}

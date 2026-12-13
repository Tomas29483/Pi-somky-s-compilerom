import { useEffect, useRef } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import { editorOptions, languageFor, monaco, registerProviders, setTier, type Lang, type Tier } from '../editor/setup.ts';
import { editChanges, pasteAllowed, record, setInternalClipboard, setTextSource } from '../recorder.ts';

const uriOf = (taskId: number) => monaco.Uri.parse(`inmemory://task/${taskId}`);
const taskOf = (uri: monaco.Uri) => Number(uri.path.replace(/^\//, ''));

/** Text of a task's model, if it was opened (used by Console/Submit and snapshots). */
export function taskText(taskId: number): string | null {
  return monaco.editor.getModel(uriOf(taskId))?.getValue() ?? null;
}

/** Create the models up front so snapshots exist for every task, with restored text. */
export function initModels(tasks: { id: number; language: Lang | null; text: string }[], tier: Tier) {
  setTier(tier);
  registerProviders();
  for (const t of tasks) {
    const uri = uriOf(t.id);
    const existing = monaco.editor.getModel(uri);
    if (existing) existing.dispose();
    monaco.editor.createModel(t.text, languageFor(tier, t.language), uri);
  }
  setTextSource(taskText);
}

export function disposeModels() {
  for (const m of monaco.editor.getModels()) m.dispose();
}

export function CodeEditor({ taskId, tier, readOnly }: { taskId: number; tier: Tier; readOnly?: boolean }) {
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);

  const onMount: OnMount = (editor) => {
    editorRef.current = editor;
    const node = editor.getContainerDomNode();
    let pasting = false;

    editor.onDidChangeModelContent((e) => {
      const model = editor.getModel();
      if (!model || e.isFlush) return;
      editChanges(taskOf(model.uri), e.changes, pasting);
    });

    const copy = () => {
      const model = editor.getModel();
      const sels = editor.getSelections() ?? [];
      if (!model || !sels.length) return;
      // with an empty selection, copy/cut take the whole line (emptySelectionClipboard)
      const text = sels.every((s) => s.isEmpty())
        ? sels.map((s) => model.getLineContent(s.startLineNumber) + model.getEOL()).join('')
        : sels.map((s) => model.getValueInRange(s)).join(model.getEOL());
      setInternalClipboard(text);
    };
    node.addEventListener('copy', copy, true);
    node.addEventListener('cut', copy, true);
    node.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text/plain') ?? '';
      const model = editor.getModel();
      const task = model ? taskOf(model.uri) : null;
      if (!pasteAllowed(text)) {
        e.preventDefault();
        e.stopPropagation();
        record('paste_blocked', { len: text.length }, task);
        return;
      }
      record('paste', { len: text.length }, task);
      pasting = true;
      setTimeout(() => { pasting = false; }, 0);
    }, true);
    editor.focus();
  };

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly: !!readOnly });
  }, [readOnly]);

  return (
    <Editor
      className="code-editor"
      path={uriOf(taskId).toString()}
      keepCurrentModel
      options={{ ...editorOptions(tier), readOnly: !!readOnly }}
      theme="vs"
      onMount={onMount}
      loading=""
    />
  );
}

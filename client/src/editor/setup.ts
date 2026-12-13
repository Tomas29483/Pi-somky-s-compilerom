// Monaco, bundled (no CDN: the exam network has no internet), plus the per-exam feature tiers:
//   plain        plain text, no highlighting, no suggestions
//   highlight    syntax highlighting only
//   autocomplete highlighting + keyword/builtin/word completion
//   docs         autocompletion + signatures and short descriptions (hover and suggest details)
import * as monaco from './monaco.ts';
import { loader } from '@monaco-editor/react';
import EditorWorker from 'monaco-vs/editor/editor.worker.js?worker';
import { LIBRARY, type Entry } from './library.ts';

export type Tier = 'plain' | 'highlight' | 'autocomplete' | 'docs';
export type Lang = 'python' | 'php' | 'csharp' | 'sql';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};
loader.config({ monaco });

export const MONACO_LANGUAGE: Record<Lang, string> = { python: 'python', php: 'php', csharp: 'csharp', sql: 'mysql' };

let tier: Tier = 'highlight';
export function setTier(t: Tier) {
  tier = t;
}

/** Editor options for a tier. */
export function editorOptions(t: Tier): monaco.editor.IStandaloneEditorConstructionOptions {
  const suggest = t === 'autocomplete' || t === 'docs';
  return {
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 15,
    tabSize: 4,
    insertSpaces: true,
    scrollBeyondLastLine: false,
    renderWhitespace: 'selection',
    contextmenu: false, // its Paste entry would read the system clipboard directly
    dragAndDrop: true,
    dropIntoEditor: { enabled: false },
    pasteAs: { enabled: false },
    copyWithSyntaxHighlighting: false,
    links: false,
    quickSuggestions: suggest ? { other: true, comments: false, strings: false } : false,
    suggestOnTriggerCharacters: suggest,
    wordBasedSuggestions: suggest ? 'currentDocument' : 'off',
    parameterHints: { enabled: t === 'docs' },
    hover: { enabled: t === 'docs' ? 'on' : 'off' },
    snippetSuggestions: suggest ? 'inline' : 'none',
    suggest: { showWords: suggest, preview: false, showStatusBar: false },
    inlayHints: { enabled: 'off' },
    occurrencesHighlight: t === 'plain' ? 'off' : 'singleFile',
    matchBrackets: t === 'plain' ? 'never' : 'always',
    bracketPairColorization: { enabled: t !== 'plain' },
    guides: { indentation: t !== 'plain', bracketPairs: false },
    folding: t !== 'plain',
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
    unicodeHighlight: { ambiguousCharacters: false },
  };
}

export function languageFor(t: Tier, lang: Lang | null): string {
  if (t === 'plain' || !lang) return 'plaintext';
  return MONACO_LANGUAGE[lang];
}

const KIND: Record<Entry['kind'], monaco.languages.CompletionItemKind> = {
  keyword: monaco.languages.CompletionItemKind.Keyword,
  function: monaco.languages.CompletionItemKind.Function,
  method: monaco.languages.CompletionItemKind.Method,
  class: monaco.languages.CompletionItemKind.Class,
  snippet: monaco.languages.CompletionItemKind.Snippet,
};

let registered = false;
export function registerProviders() {
  if (registered) return;
  registered = true;
  for (const [lang, entries] of Object.entries(LIBRARY) as [Lang, Entry[]][]) {
    const id = MONACO_LANGUAGE[lang];
    monaco.languages.registerCompletionItemProvider(id, {
      triggerCharacters: lang === 'php' ? ['$', '>'] : ['.'],
      provideCompletionItems(model, position) {
        if (tier !== 'autocomplete' && tier !== 'docs') return { suggestions: [] };
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1);
        const afterDot = /\.\s*$|->\s*$/.test(before);
        return {
          suggestions: entries
            .filter((e) => (afterDot ? e.kind === 'method' : e.kind !== 'method'))
            .map((e) => ({
              label: e.label,
              kind: KIND[e.kind],
              insertText: e.insert ?? e.label,
              insertTextRules: e.insert?.includes('$') ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              detail: tier === 'docs' ? e.sig : undefined,
              documentation: tier === 'docs' && e.doc ? e.doc : undefined,
              range,
            })),
        };
      },
    });
    monaco.languages.registerHoverProvider(id, {
      provideHover(model, position) {
        if (tier !== 'docs') return null;
        const w = model.getWordAtPosition(position);
        if (!w) return null;
        const e = entries.find((x) => x.label === w.word && x.sig);
        if (!e) return null;
        return {
          range: new monaco.Range(position.lineNumber, w.startColumn, position.lineNumber, w.endColumn),
          contents: [{ value: '```\n' + e.sig + '\n```' }, ...(e.doc ? [{ value: e.doc }] : [])],
        };
      },
    });
  }
}

export { monaco };

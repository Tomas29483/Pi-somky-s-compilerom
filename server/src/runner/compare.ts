export type CompareMode = 'exact' | 'trim' | 'tokens';

function normalizeLines(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}

/** Compare program output with the expected output of a test. */
export function outputMatches(actual: string, expected: string, mode: CompareMode): boolean {
  switch (mode) {
    case 'exact':
      return actual === expected;
    case 'trim':
      // ignore trailing spaces on each line, CRLF vs LF, and trailing blank lines
      return normalizeLines(actual) === normalizeLines(expected);
    case 'tokens': {
      const t = (s: string) => s.split(/\s+/).filter(Boolean);
      const a = t(actual);
      const e = t(expected);
      return a.length === e.length && a.every((x, i) => x === e[i]);
    }
  }
}

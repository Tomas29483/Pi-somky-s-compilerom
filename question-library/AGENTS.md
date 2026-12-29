# AGENTS.md — writing questions for the question library

This folder is the shared **question library** of Písomky s compilerom. Every `*.json` file here
is loaded by the server at start (`server/src/library.ts`) and shown to all teachers under
**Library**, from where they add questions to their exams ("Add from library" in the exam
editor). Teachers can also import such a file in the Library page.

Read this whole file before generating questions. Output **only valid JSON** in the format
below, then check it (see "Checking a file").

## File format

One file = one topic or set, UTF-8, named `<language>-<topic>.json` in lowercase ASCII with
hyphens (`python-cykly.json`, `sql-joins.json`, `teoria-siete.json`).

```json
{
  "format": "pisomky-questions",
  "version": 1,
  "questions": [ { ...question... }, { ...question... } ]
}
```

Questions are identified by file name + position. **Append new questions at the end** of an
existing file; reordering or deleting replaces the library copies (exams that already contain a
question keep their own copy, so nothing breaks).

## A question

A question is one exam task (the same object the exam editor exports in its JSON, in `tasks`),
plus two library fields:

| field | type | required | meaning |
|---|---|---|---|
| `topic` | string ≤ 128 | recommended | group in the library, e.g. `"Cykly"`, `"SELECT a WHERE"` |
| `tags` | string[] (≤ 20, each ≤ 40) | optional | search words, e.g. `["for", "súčet", "začiatočník"]` |
| `kind` | `"code"` \| `"choice"` \| `"fill"` | yes | programming task, multiple choice (a/b/c/d), fill-in |
| `title` | string 1–255 | yes | short name shown in the pager and lists |
| `body` | string | yes | the assignment shown to students as entered (plain text, newlines kept) |
| `points` | number 0–1000 | yes | points for the task (code: split evenly over the final tests) |

Write `title` and `body` in the language the students are taught in (Slovak for this school),
in the same style as a teacher's assignment: what the program reads, what it prints, with one
worked example. Do not mention tests, hidden tests or hints in the body.

### `kind: "code"` — programming task

| field | type | meaning |
|---|---|---|
| `language` | `"python"` \| `"php"` \| `"csharp"` \| `"sql"` | required |
| `starterCode` | string \| null | code the editor starts with (can be null) |
| `referenceSolution` | string \| null | **always give one** (not for SQL): a correct solution; teachers re-run it to regenerate outputs and measure limits |
| `inputBounds` | array \| null | input ranges shown to students, one entry per input line (see below); not for SQL |
| `timeLimitMs` | int 100–20000 \| null | CPU time per test; null = language default (Python/PHP 2 s, C# 3 s) |
| `memoryLimitKb` | int 16384–1048576 \| null | memory per test; null = default (256 MB, C# 384 MB) |
| `sqlTemplate` | string \| null | SQL only: `CREATE TABLE` + `INSERT` loaded into every run's empty database |
| `tests` | array (≤ 200) | the tests, see below |

Tests come in **two groups** (the editor shows them as two sections): `"hidden": false` =
**shown tests**, run on every "Submit" during the exam (students see only pass/fail and the
hint, never the input or output); `"hidden": true` = **hidden tests**, run only for the final
grade after the exam. Every code task needs **3–6 shown tests** (easy cases, the example from
the body) and **at least as many hidden tests** (edge cases: minimum and maximum of every input,
zero, negative numbers, empty list when allowed, duplicates, large inputs near the limits).

A test of a Python/PHP/C# task:

```json
{ "hidden": false, "input": "3\n1 2 3\n", "expectedOutput": "6\n", "compareMode": "trim", "hint": "Sčítaj všetky čísla." }
```

- `input`: exactly what the program reads on stdin; end every line with `\n`.
- `expectedOutput`: exactly what the reference solution prints for that input. **Run the
  reference solution to get it** (`python3 -I main.py < input`), never compute it in your head.
- `compareMode`: `"trim"` (default; trailing spaces of lines and empty lines at the end ignored),
  `"tokens"` (any whitespace between words/numbers; use it for space-separated lists),
  `"exact"` (byte for byte; only when whitespace matters).
- `hint`: optional short text shown when this test fails ("Pozor na záporné čísla."). Never
  reveal the expected output in it. null or omitted when there is nothing useful to say.
- Inputs within one task must differ (the editor warns about duplicate inputs).

A test of an SQL task (MySQL 9; the student's query runs on a fresh copy of `sqlTemplate`):

```json
{ "hidden": false, "referenceSql": "SELECT meno FROM ziaci WHERE trieda = '3.A' ORDER BY meno;", "setupSql": null, "checkSql": null, "ordered": true, "hint": null }
```

- `referenceSql` (**required**): the correct query; its result set is compared with the
  student's result set.
- `ordered`: true only when the body asks for an order (ORDER BY).
- `setupSql`: optional extra statements run before the query (e.g. different data for a hidden
  test: `DELETE FROM ziaci; INSERT INTO ziaci VALUES ...`).
- `checkSql`: for tasks where the student changes data (UPDATE/INSERT/DELETE): a SELECT run
  afterwards on both databases and compared, e.g. `SELECT id, trieda FROM ziaci ORDER BY id;`.
- Hidden SQL tests use `setupSql` to change the data so a hard-coded answer fails.

### `inputBounds` (optional, code tasks except SQL)

One entry per line of input, in order. Students see them under the assignment, and teachers
generate random tests from them.

```json
[
  { "name": "n", "type": "int", "min": 1, "max": 1000 },
  { "name": "čísla", "type": "list", "min": -1000, "max": 1000, "count": "n" }
]
```

`type`: `"int"` (whole number), `"decimal"`, `"list"` (whole numbers on one line separated by
spaces; `count` = a fixed number like `"10"` or the name of an earlier `int` entry), `"text"`
(lowercase letters; `min`/`max` = length). Names unique; `min ≤ max`; every test input must
fit the bounds.

### `kind: "choice"` — multiple choice

```json
{ "kind": "choice", "title": "...", "body": "Ktorý príkaz ...?", "points": 1,
  "choices": ["for", "while", "print", "if"], "correct": [2] }
```

`choices`: 2–26 answers (shown as a), b), c) ...); usually 4. `correct`: indices (0 = a) of all
correct answers; the student must mark exactly these. Make the wrong answers plausible; avoid
"all of the above".

### `kind: "fill"` — fill-in

```json
{ "kind": "fill", "title": "...", "body": "Aký je výstup programu print(7 // 2)?", "points": 1,
  "correct": ["3"] }
```

`correct`: every accepted answer as text. Comparison ignores case and extra spaces, nothing
else, so list variants (`["3", "3.0"]`, `["while", "while cyklus"]`). The answer should be short
and unambiguous.

## Language rules (what the server runs)

- **Python 3.15**, run as `python -I main.py`: standard library only, read with `input()`,
  print with `print()`. No files, no network, no third-party packages.
- **PHP 8.6 CLI**: code without `<?php` is all PHP (do not add the tag in starter code or
  solutions unless the task is about HTML templates). Read with `fgets(STDIN)`/`trim()`.
- **C# (.NET 11)**: one file, top-level statements allowed; `System`, `System.Collections.Generic`,
  `System.IO`, `System.Linq`, `System.Text` and `System.Threading(.Tasks)` are imported
  already. Read with `Console.ReadLine()!`.
- **SQL**: MySQL 9 syntax (not SQLite, not MariaDB specifics). Keep templates small
  (≤ 50 rows), with `PRIMARY KEY`s and readable Slovak names without diacritics in identifiers.
- Output format must be stated in the body precisely (one number per line, separated by
  spaces, two decimal places, ...). Prefer `compareMode: "tokens"` for lists of numbers.
- Outputs must be deterministic: no randomness, no current time, no dict/set order reliance.

## Quality checklist

- [ ] JSON parses; every question has `kind`, `title`, `body`, `points`.
- [ ] Code tasks: `language`, `referenceSolution` (not SQL), 3–6 shown and ≥ as many hidden tests.
- [ ] Every `expectedOutput` was produced by running `referenceSolution` on that `input`.
- [ ] Example in the body = the first shown test.
- [ ] Inputs fit `inputBounds`; edge cases are in the hidden tests.
- [ ] Choice: `correct` indices exist; fill: all reasonable answer variants listed.
- [ ] Titles unique within the file; text is grammatical Slovak with diacritics.
- [ ] Points: about 1 for choice/fill, 3–10 for code tasks by difficulty.

## Checking a file

```bash
cd server && node src/cli.ts check-library ../question-library/python-zaklady.json
```

It runs the same validation as the server and warns about code tasks without hidden tests. The
server skips a broken file at start (logged) and keeps what it loaded from it before.
After adding or changing files, deploy (`deploy/pi/deploy.sh`); the server reloads the folder
when it starts.

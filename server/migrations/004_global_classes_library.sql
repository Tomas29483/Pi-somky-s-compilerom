-- Classes are shared by all teachers (classes.teacher_id is now only who created the class), so
-- an exam has its own owner.
ALTER TABLE exams ADD COLUMN teacher_id INT UNSIGNED NULL AFTER class_id;
UPDATE exams e JOIN classes c ON c.id = e.class_id SET e.teacher_id = c.teacher_id;
ALTER TABLE exams MODIFY teacher_id INT UNSIGNED NOT NULL;
ALTER TABLE exams ADD CONSTRAINT fk_exams_teacher FOREIGN KEY (teacher_id) REFERENCES teachers(id);
ALTER TABLE exams ADD INDEX (teacher_id, created_at);

-- Question library, shared by all teachers. `task` is one task in the exam editor's format
-- (question-library/AGENTS.md). Questions from question-library/*.json have `source` set
-- (file + position) and are refreshed from the files at server start; teachers' own have NULL.
CREATE TABLE library_questions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  source VARCHAR(255) NULL UNIQUE,
  kind ENUM('code','choice','fill') NOT NULL,
  language ENUM('python','php','csharp','sql') NULL,
  title VARCHAR(255) NOT NULL,
  topic VARCHAR(128) NULL,
  tags JSON NULL,
  task JSON NOT NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (created_by) REFERENCES teachers(id) ON DELETE SET NULL,
  INDEX (kind, language)
);

-- Console runs where the student typed the input while the program ran (runner/terminal.ts).
-- They cannot be resumed after a restart, so recovery skips them.
ALTER TABLE submissions ADD COLUMN interactive TINYINT(1) NOT NULL DEFAULT 0 AFTER mode;

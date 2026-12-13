-- Students who ended the exam themselves (from the client); they cannot log back in while the
-- exam stays open, unless the teacher lets them.
CREATE TABLE exam_finishes (
  exam_id INT UNSIGNED NOT NULL,
  student_id INT UNSIGNED NOT NULL,
  finished_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (exam_id, student_id),
  FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

-- The teacher's own solution of a code task: generates expected outputs and measures time/memory.
ALTER TABLE tasks ADD COLUMN reference_solution MEDIUMTEXT NULL AFTER starter_code;

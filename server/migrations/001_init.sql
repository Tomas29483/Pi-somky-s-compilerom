-- Core schema. Times are UTC, DATETIME(3).

CREATE TABLE teachers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(128) NOT NULL,
  locale VARCHAR(16) NOT NULL DEFAULT 'sk',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
);

-- trieda
CREATE TABLE classes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  teacher_id INT UNSIGNED NOT NULL,
  name VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (teacher_id) REFERENCES teachers(id)
);

CREATE TABLE students (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  class_id INT UNSIGNED NOT NULL,
  username VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(128) NOT NULL,
  disabled TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
);

-- One active session per account: a new login revokes the previous one.
CREATE TABLE sessions (
  id CHAR(64) PRIMARY KEY,                 -- sha256 of the bearer token
  account_type ENUM('teacher','student') NOT NULL,
  account_id INT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_at DATETIME(3) NULL,
  revoke_reason VARCHAR(32) NULL,
  ip VARCHAR(45) NULL,
  client_info JSON NULL,
  INDEX (account_type, account_id, revoked_at)
);

CREATE TABLE exams (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  class_id INT UNSIGNED NOT NULL,
  title VARCHAR(255) NOT NULL,
  status ENUM('draft','open','closed') NOT NULL DEFAULT 'draft',
  editor_tier ENUM('plain','highlight','autocomplete','docs') NOT NULL DEFAULT 'highlight',
  show_tests_panel TINYINT(1) NOT NULL DEFAULT 0,
  submit_cooldown_s INT UNSIGNED NOT NULL DEFAULT 45,
  opened_at DATETIME(3) NULL,
  closed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
);

CREATE TABLE tasks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  exam_id INT UNSIGNED NOT NULL,
  position INT NOT NULL,
  kind ENUM('code','choice','fill') NOT NULL,
  title VARCHAR(255) NOT NULL,
  body MEDIUMTEXT NOT NULL,                -- zadanie, shown as entered (not translated)
  points DECIMAL(6,2) NOT NULL DEFAULT 1,
  -- code tasks
  language ENUM('python','php','csharp','sql') NULL,
  starter_code MEDIUMTEXT NULL,
  time_limit_ms INT UNSIGNED NULL,
  memory_limit_kb INT UNSIGNED NULL,
  sql_template MEDIUMTEXT NULL,            -- DDL + data loaded into each throwaway database
  -- choice / fill tasks
  choices JSON NULL,                       -- ["a text","b text",...]
  correct JSON NULL,                       -- choice: [indices]; fill: ["accepted answer", ...]
  FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
  INDEX (exam_id, position)
);

CREATE TABLE tests (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  task_id INT UNSIGNED NOT NULL,
  position INT NOT NULL,
  hidden TINYINT(1) NOT NULL DEFAULT 0,    -- hidden tests only run for the final grade
  hint TEXT NULL,                          -- shown when this test fails
  -- program tasks
  input MEDIUMTEXT NULL,
  expected_output MEDIUMTEXT NULL,
  compare_mode ENUM('exact','trim','tokens') NOT NULL DEFAULT 'trim',
  -- SQL tasks
  setup_sql MEDIUMTEXT NULL,
  reference_sql MEDIUMTEXT NULL,
  check_sql MEDIUMTEXT NULL,
  ordered TINYINT(1) NOT NULL DEFAULT 0,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  INDEX (task_id, position)
);

CREATE TABLE submissions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  student_id INT UNSIGNED NOT NULL,
  task_id INT UNSIGNED NOT NULL,
  mode ENUM('run','grade','final') NOT NULL,
  code MEDIUMTEXT NOT NULL,
  stdin MEDIUMTEXT NULL,
  status ENUM('queued','running','done','error') NOT NULL DEFAULT 'queued',
  result JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at DATETIME(3) NULL,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  INDEX (student_id, task_id, mode, created_at),
  INDEX (status)
);

-- answers to choice / fill tasks (latest wins)
CREATE TABLE answers (
  student_id INT UNSIGNED NOT NULL,
  task_id INT UNSIGNED NOT NULL,
  answer JSON NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (student_id, task_id),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

-- live editor telemetry and anticheat reports; seq per session detects gaps
CREATE TABLE telemetry_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  session_id CHAR(64) NOT NULL,
  student_id INT UNSIGNED NOT NULL,
  exam_id INT UNSIGNED NOT NULL,
  task_id INT UNSIGNED NULL,
  seq BIGINT UNSIGNED NOT NULL,
  type VARCHAR(32) NOT NULL,
  client_ts BIGINT NOT NULL,               -- ms since epoch, client clock
  server_ts DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  payload JSON NOT NULL,
  UNIQUE KEY (session_id, seq),
  INDEX (exam_id, student_id, client_ts)
);

CREATE TABLE flags (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  exam_id INT UNSIGNED NOT NULL,
  student_id INT UNSIGNED NOT NULL,
  type VARCHAR(48) NOT NULL,
  severity TINYINT UNSIGNED NOT NULL,      -- 1 low .. 3 high
  details JSON NULL,
  at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX (exam_id, student_id)
);

-- Input ranges of a code task (shared/src/bounds.ts): one entry per line of input. Generate random
-- tests in the exam editor and are shown to students under the instructions.
ALTER TABLE tasks ADD COLUMN input_bounds JSON NULL AFTER reference_solution;

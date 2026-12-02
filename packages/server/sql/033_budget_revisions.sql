-- Budget reviews: every program moves Original (0) -> Revision I (1) -> Revision II (2).
--
-- program_budget_lines always holds the CURRENT stage's figures, so every calculation
-- (totals, dashboard, requisition defaults) automatically uses the latest review.
-- When a program moves to the next stage, the figures of the stage it leaves are frozen
-- into program_budget_line_revisions, so earlier reviews are never lost.
--
-- Safe to run more than once.

ALTER TABLE programs
  ADD COLUMN IF NOT EXISTS current_revision TINYINT NOT NULL DEFAULT 0 AFTER type;

-- One row per stage a program has reached (who started it, when, how).
CREATE TABLE IF NOT EXISTS program_budget_revisions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  program_id BIGINT UNSIGNED NOT NULL,
  revision TINYINT NOT NULL,
  started_by CHAR(36) NULL,
  started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note VARCHAR(500) NULL,
  source VARCHAR(20) NOT NULL DEFAULT 'manual', -- manual | upload
  PRIMARY KEY (id),
  UNIQUE KEY uq_program_budget_revisions (program_id, revision),
  CONSTRAINT fk_program_budget_revisions_program
    FOREIGN KEY (program_id) REFERENCES programs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Frozen figures of a budget line in a completed stage.
-- has_breakdown = 0 when only a total is known (imported from the Original / Rev I
-- total columns of NAD's budget workbook); unit_price is then NULL.
CREATE TABLE IF NOT EXISTS program_budget_line_revisions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  budget_line_id BIGINT UNSIGNED NOT NULL,
  revision TINYINT NOT NULL,
  quantity DECIMAL(18,4) NULL,
  frequency DECIMAL(18,4) NULL,
  unit_price DECIMAL(18,2) NULL,
  units VARCHAR(255) NULL,
  total_amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  has_breakdown TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_budget_line_revisions (budget_line_id, revision),
  CONSTRAINT fk_budget_line_revisions_line
    FOREIGN KEY (budget_line_id) REFERENCES program_budget_lines (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

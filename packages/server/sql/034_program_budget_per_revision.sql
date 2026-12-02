-- The program's overall budget amount is reviewed too: each review stage records the
-- program budget that applied in it. programs.budget_amount stays the CURRENT
-- (latest review) amount, which is what calculations use.
--
-- Safe to run more than once.

ALTER TABLE program_budget_revisions
  ADD COLUMN IF NOT EXISTS budget_amount DECIMAL(18,2) NULL AFTER revision;

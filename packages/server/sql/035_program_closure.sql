-- Program closure: at the end of the year a user with can_close_program closes a
-- program once every requisition on it is finished (accountability in and closed,
-- or the requisition was rejected). A closed program takes no new requisitions or
-- budget changes.
--
-- Safe to run more than once.

-- 1. programs.status becomes ENUM('active','closed'). Anything that isn't already
--    'closed' (e.g. 'Active', '', NULL or old values) is normalised to 'active' first,
--    otherwise the MODIFY would fail or silently blank the value.
UPDATE programs
SET status = 'active'
WHERE status IS NULL OR LOWER(TRIM(status)) <> 'closed';

UPDATE programs
SET status = 'closed'
WHERE LOWER(TRIM(status)) = 'closed' AND status <> 'closed';

ALTER TABLE programs
  MODIFY COLUMN status ENUM('active', 'closed') NOT NULL DEFAULT 'active';

-- 2. Who closed it, when and why.
ALTER TABLE programs
  ADD COLUMN IF NOT EXISTS closed_at DATETIME NULL AFTER status,
  ADD COLUMN IF NOT EXISTS closed_by CHAR(36) NULL AFTER closed_at,
  ADD COLUMN IF NOT EXISTS closure_note VARCHAR(500) NULL AFTER closed_by;


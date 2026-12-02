-- When an accountability has a positive variance (money requested but not spent),
-- the reporter must upload the deposit receipt for the returned balance before
-- the accountability can be submitted. The file lives in public/accountability_docs.
--
-- Safe to run more than once.

ALTER TABLE accountability_records
  ADD COLUMN IF NOT EXISTS variance_receipt_name VARCHAR(255) NULL AFTER variance_amount;

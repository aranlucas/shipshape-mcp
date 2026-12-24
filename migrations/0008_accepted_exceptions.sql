-- Failures the owner accepts for one repository. Rows outlive results and
-- inventory changes: a reason cannot be recomputed, and reads join on both.
CREATE TABLE accepted_exceptions (
  repo_full_name TEXT NOT NULL,
  practice_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  until TEXT, -- last accepted day (YYYY-MM-DD, UTC); NULL never expires
  practice_version TEXT NOT NULL, -- hash of the checks that were accepted
  accepted_checks_json TEXT NOT NULL, -- positions of the checks that were failing
  accepted_at TEXT NOT NULL,
  PRIMARY KEY (repo_full_name, practice_id)
);

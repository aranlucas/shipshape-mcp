-- Let job recovery scan only results marked for retry.
CREATE INDEX results_retrying ON results (repo_full_name, practice_id) WHERE retrying = 1;

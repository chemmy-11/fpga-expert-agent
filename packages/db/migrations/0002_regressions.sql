PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;
CREATE TABLE regressions(
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL,
  baseline_run_id TEXT NOT NULL REFERENCES runs(id),
  baseline_json TEXT NOT NULL,
  allowed_json TEXT NOT NULL,
  checks_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX regression_project ON regressions(project_id,created_at);
CREATE TABLE regression_candidates(
  regression_id TEXT NOT NULL REFERENCES regressions(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  label TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('selected','rerun')),
  added_at TEXT NOT NULL,
  PRIMARY KEY(regression_id,run_id)
);
CREATE INDEX regression_candidate_run ON regression_candidates(run_id);
CREATE TABLE regression_matrices(
  regression_id TEXT PRIMARY KEY REFERENCES regressions(id),
  definition_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE rag_evaluations(
  id TEXT PRIMARY KEY,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX rag_evaluation_created ON rag_evaluations(created_at);
PRAGMA user_version=2;
COMMIT;

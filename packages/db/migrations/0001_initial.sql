PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
BEGIN IMMEDIATE;
CREATE TABLE workspaces(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, policy_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE mounts(
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces,
  root TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('project','read','kb-write')),
  identity_json TEXT NOT NULL, UNIQUE(workspace_id,root)
);
CREATE TABLE projects(
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces,
  mount_id TEXT NOT NULL REFERENCES mounts, rel TEXT NOT NULL, name TEXT NOT NULL,
  config_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, UNIQUE(mount_id,rel)
);
CREATE TABLE settings(
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL, version INTEGER NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE sessions(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, mode TEXT NOT NULL
    CHECK(mode IN ('chat','build')), title TEXT NOT NULL, status TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE runtime_segments(
  session_id TEXT NOT NULL REFERENCES sessions, epoch INTEGER NOT NULL, sdk_id TEXT NOT NULL,
  route_json TEXT NOT NULL, profile_sha TEXT NOT NULL, state TEXT NOT NULL,
  started_at TEXT NOT NULL, ended_at TEXT, PRIMARY KEY(session_id,epoch)
);
CREATE TABLE tasks(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, parent_id TEXT REFERENCES tasks,
  title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','running','waiting','review','done','abandoned')),
  revision INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, reason TEXT, updated_at TEXT NOT NULL
);
CREATE TABLE task_revisions(
  task_id TEXT NOT NULL REFERENCES tasks, revision INTEGER NOT NULL, template TEXT NOT NULL,
  goal TEXT NOT NULL, spec_json TEXT NOT NULL, sha TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(task_id,revision)
);
CREATE TABLE criteria(
  task_id TEXT NOT NULL, revision INTEGER NOT NULL, key TEXT NOT NULL, rule TEXT NOT NULL,
  params_json TEXT NOT NULL, required INTEGER NOT NULL CHECK(required IN (0,1)),
  PRIMARY KEY(task_id,revision,key),
  FOREIGN KEY(task_id,revision) REFERENCES task_revisions(task_id,revision)
);
CREATE TABLE runs(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions,
  task_id TEXT, revision INTEGER, state TEXT NOT NULL, resume_state TEXT, reason TEXT,
  binding_json TEXT NOT NULL, budget_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL, ended_at TEXT,
  CHECK((task_id IS NULL)=(revision IS NULL)),
  FOREIGN KEY(task_id,revision) REFERENCES task_revisions(task_id,revision)
);
CREATE UNIQUE INDEX active_session_run ON runs(session_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX active_task_run ON runs(task_id) WHERE task_id IS NOT NULL AND ended_at IS NULL;
CREATE TABLE plans(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, digest TEXT NOT NULL,
  scope_json TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(run_id,digest)
);
CREATE UNIQUE INDEX active_plan ON plans(run_id) WHERE state='approved';
CREATE TABLE project_writers(
  project_id TEXT PRIMARY KEY REFERENCES projects, run_id TEXT UNIQUE NOT NULL REFERENCES runs,
  generation INTEGER NOT NULL, leased_at TEXT NOT NULL
);
CREATE TABLE snapshots(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, phase TEXT NOT NULL,
  input_digest TEXT NOT NULL, manifest_sha TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE changes(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, plan_id TEXT NOT NULL REFERENCES plans,
  file_ref TEXT NOT NULL, before_sha TEXT, after_sha TEXT, diff_sha TEXT, state TEXT NOT NULL,
  undo_of TEXT REFERENCES changes, created_at TEXT NOT NULL
);
CREATE TABLE turns(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions, epoch INTEGER NOT NULL,
  run_id TEXT REFERENCES runs, sdk_message_id TEXT, context_json TEXT NOT NULL,
  usage_json TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL,
  FOREIGN KEY(session_id,epoch) REFERENCES runtime_segments(session_id,epoch)
);
CREATE TABLE messages(
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns, seq INTEGER NOT NULL,
  kind TEXT NOT NULL, body_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(turn_id,seq)
);
CREATE TABLE approvals(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions, epoch INTEGER NOT NULL,
  run_id TEXT REFERENCES runs, kind TEXT NOT NULL, request_key TEXT NOT NULL, subject_sha TEXT NOT NULL,
  payload_json TEXT NOT NULL, state TEXT NOT NULL, expires_at TEXT, decision_json TEXT, decided_at TEXT,
  UNIQUE(session_id,epoch,request_key)
);
CREATE TABLE grants(
  id TEXT PRIMARY KEY, approval_id TEXT UNIQUE NOT NULL REFERENCES approvals,
  task_id TEXT REFERENCES tasks, session_id TEXT REFERENCES sessions,
  scope_sha TEXT NOT NULL, scope_json TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT,
  CHECK((task_id IS NULL)<>(session_id IS NULL))
);
CREATE TABLE jobs(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, plan_id TEXT NOT NULL REFERENCES plans,
  snapshot_id TEXT NOT NULL REFERENCES snapshots, grant_id TEXT REFERENCES grants,
  step_id TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt>0), kind TEXT NOT NULL,
  spec_json TEXT NOT NULL, spec_sha TEXT NOT NULL, state TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0, receipt_json TEXT, reason TEXT, created_at TEXT NOT NULL,
  ended_at TEXT, UNIQUE(run_id,step_id,attempt)
);
CREATE INDEX job_dispatch ON jobs(state,created_at);
CREATE TABLE job_events(
  job_id TEXT NOT NULL REFERENCES jobs, seq INTEGER NOT NULL, payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY(job_id,seq)
);
CREATE TABLE continuations(
  run_id TEXT NOT NULL REFERENCES runs, step_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs,
  state TEXT NOT NULL, turn_id TEXT REFERENCES turns, PRIMARY KEY(run_id,step_id,job_id)
);
CREATE TABLE blobs(
  sha TEXT PRIMARY KEY CHECK(length(sha)=64), size INTEGER NOT NULL CHECK(size>=0),
  store_key TEXT NOT NULL, materialized INTEGER NOT NULL DEFAULT 0 CHECK(materialized IN (0,1)),
  integrity TEXT NOT NULL, checked_at TEXT NOT NULL
);
CREATE TABLE artifacts(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, job_id TEXT REFERENCES jobs,
  origin TEXT NOT NULL, source_artifact_id TEXT REFERENCES artifacts, kind TEXT NOT NULL,
  sha TEXT NOT NULL REFERENCES blobs, input_digest TEXT NOT NULL, meta_json TEXT NOT NULL,
  captured_at TEXT NOT NULL
);
CREATE INDEX artifacts_per_run ON artifacts(run_id,kind);
CREATE TABLE evaluations(
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs, evidence_sha TEXT NOT NULL,
  rules_sha TEXT NOT NULL, review_sha TEXT, created_at TEXT NOT NULL, UNIQUE(id,run_id)
);
CREATE TABLE findings(
  evaluation_id TEXT NOT NULL REFERENCES evaluations, key TEXT NOT NULL, rule TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('pass','fail','insufficient','pending_manual')),
  reason_code TEXT NOT NULL, detail_json TEXT NOT NULL, PRIMARY KEY(evaluation_id,key)
);
CREATE TABLE finding_refs(
  evaluation_id TEXT NOT NULL, key TEXT NOT NULL, artifact_id TEXT NOT NULL REFERENCES artifacts,
  locator TEXT NOT NULL, PRIMARY KEY(evaluation_id,key,artifact_id,locator),
  FOREIGN KEY(evaluation_id,key) REFERENCES findings(evaluation_id,key)
);
CREATE TABLE manual_decisions(
  id TEXT PRIMARY KEY, evaluation_id TEXT NOT NULL, key TEXT NOT NULL, actor TEXT NOT NULL,
  decision TEXT NOT NULL, evidence_sha TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL,
  FOREIGN KEY(evaluation_id,key) REFERENCES findings(evaluation_id,key)
);
CREATE TABLE acceptances(
  task_id TEXT PRIMARY KEY REFERENCES tasks, revision INTEGER NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs, evaluation_id TEXT NOT NULL, review_sha TEXT NOT NULL,
  actor TEXT NOT NULL, note TEXT NOT NULL, accepted_at TEXT NOT NULL,
  FOREIGN KEY(task_id,revision) REFERENCES task_revisions(task_id,revision),
  FOREIGN KEY(evaluation_id,run_id) REFERENCES evaluations(id,run_id)
);
CREATE TABLE kb_sources(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('personal','project')),
  project_id TEXT REFERENCES projects, mount_id TEXT REFERENCES mounts, rel TEXT NOT NULL,
  access TEXT NOT NULL, sha TEXT, state TEXT NOT NULL, meta_json TEXT NOT NULL,
  CHECK((scope='project')=(project_id IS NOT NULL))
);
CREATE TABLE kb_chunks(
  rowid INTEGER PRIMARY KEY, source_id TEXT NOT NULL REFERENCES kb_sources,
  ref_id TEXT NOT NULL UNIQUE, source_sha TEXT NOT NULL, locator TEXT NOT NULL,
  title TEXT NOT NULL, body TEXT NOT NULL, terms TEXT NOT NULL, active INTEGER NOT NULL
);
CREATE INDEX kb_active_source ON kb_chunks(source_id,active);
CREATE VIRTUAL TABLE kb_fts USING fts5(title,body,terms,tokenize='unicode61');
CREATE TABLE citations(
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns, source TEXT NOT NULL,
  sha TEXT NOT NULL, locator TEXT NOT NULL, meta_json TEXT NOT NULL
);
CREATE TABLE skill_bundles(
  digest TEXT PRIMARY KEY, manifest_json TEXT NOT NULL, status TEXT NOT NULL,
  prior_digest TEXT REFERENCES skill_bundles, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX single_active_bundle ON skill_bundles(status) WHERE status='active';
CREATE TABLE requests(
  actor TEXT NOT NULL, route TEXT NOT NULL, request_key TEXT NOT NULL,
  body_sha TEXT NOT NULL, state TEXT NOT NULL, response_json TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(actor,route,request_key)
);
CREATE TABLE events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT REFERENCES workspaces,
  topic TEXT NOT NULL, entity_id TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX event_replay ON events(workspace_id,seq);
CREATE TABLE audit_events(
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL,
  decision TEXT NOT NULL, detail_json TEXT NOT NULL, created_at TEXT NOT NULL
);
PRAGMA user_version=1;
COMMIT;


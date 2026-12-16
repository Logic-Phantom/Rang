-- 랭 2.0: 워크플로 실행 추적 · 변화 감지 · 반복 루틴 · 기억 2.0
-- 규칙: 기존 테이블은 지우거나 다시 만들지 않는다(ALTER TABLE ADD COLUMN 만). 시간은 모두 ISO-8601 UTC 문자열.

-- ---------------- 기억 2.0 (기존 행 보존, 열만 추가) ----------------
-- kind(취향·사람·계획·사실)는 기존 API 호환을 위해 그대로 두고, 새 분류는 category 로 둔다.
ALTER TABLE memories ADD COLUMN category TEXT NOT NULL DEFAULT 'profile'
  CHECK (category IN ('profile','preference','project','schedule','habit','temporary'));
ALTER TABLE memories ADD COLUMN importance TEXT NOT NULL DEFAULT 'normal'
  CHECK (importance IN ('critical','high','normal','low'));
ALTER TABLE memories ADD COLUMN expires_at TEXT;
ALTER TABLE memories ADD COLUMN last_used_at TEXT;
ALTER TABLE memories ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0;
-- 기존 행: kind → category 로 옮겨 적는다(취향→preference, 계획→schedule, 사람·사실→profile)
UPDATE memories SET category = CASE kind WHEN 'preference' THEN 'preference' WHEN 'plan' THEN 'schedule' ELSE 'profile' END;
CREATE INDEX idx_memories_category ON memories(category, importance, updated_at);
CREATE INDEX idx_memories_expires ON memories(expires_at);

-- ---------------- 워크플로 실행 기록 ----------------
-- dispatch(HTTP 204/200)는 "요청 접수"일 뿐이다. 실제 GitHub run 을 찾아 연결하고 끝날 때까지 추적한다.
CREATE TABLE workflow_executions (
  execution_id   TEXT PRIMARY KEY,
  task_id        TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  workflow_id    TEXT NOT NULL,            -- RANG_WORKFLOWS 의 key
  workflow_name  TEXT NOT NULL,            -- 화면 이름(자비스 등)
  workflow_file  TEXT NOT NULL,            -- daily.yml
  repository     TEXT NOT NULL,            -- owner/repo
  branch         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('pending_approval','dispatching','accepted','queued','in_progress','completed','failed','cancelled','timed_out','unknown')),
  requested_at   TEXT NOT NULL,
  dispatched_at  TEXT,
  started_at     TEXT,
  completed_at   TEXT,
  github_run_id  INTEGER,
  github_run_url TEXT,
  conclusion     TEXT,
  error_message  TEXT,
  retry_count    INTEGER NOT NULL DEFAULT 0,
  retry_of       TEXT,
  initiated_by   TEXT NOT NULL CHECK (initiated_by IN ('user_approval','auto_allowed','retry')),
  idempotency_key TEXT NOT NULL UNIQUE,
  match_method   TEXT,                     -- dispatch_response | correlation | window | null
  check_count    INTEGER NOT NULL DEFAULT 0,
  next_check_at  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_wfx_active ON workflow_executions(status, next_check_at);
CREATE INDEX idx_wfx_workflow ON workflow_executions(workflow_id, requested_at);
-- 같은 GitHub run 을 두 기록에 연결하지 않는다
CREATE UNIQUE INDEX idx_wfx_run ON workflow_executions(repository, github_run_id) WHERE github_run_id IS NOT NULL;

-- ---------------- 변화 감지 ----------------
-- 원천별 마지막 관찰값(비교 기준). 금액·종목명 같은 민감 원문은 넣지 않고 비교에 필요한 최소값만 둔다.
CREATE TABLE change_snapshots (
  source      TEXT PRIMARY KEY,
  data_json   TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  compared_at TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
-- 감지된 변화. fingerprint 가 같으면 다시 만들지 않는다(같은 변화 반복 알림 방지).
CREATE TABLE change_events (
  id              TEXT PRIMARY KEY,
  source          TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('automation','workflow','fixedcost','market','cheongyak','system')),
  kind            TEXT NOT NULL,
  severity        TEXT NOT NULL CHECK (severity IN ('critical','normal','info')),
  title           TEXT NOT NULL,
  detail          TEXT,
  href            TEXT,
  ref             TEXT,
  fingerprint     TEXT NOT NULL UNIQUE,
  previous_json   TEXT,
  current_json    TEXT,
  detected_at     TEXT NOT NULL,
  notify_state    TEXT NOT NULL DEFAULT 'pending' CHECK (notify_state IN ('pending','sent','muted','skipped')),
  notified_at     TEXT,
  acknowledged_at TEXT
);
CREATE INDEX idx_changes_detected ON change_events(detected_at);
CREATE INDEX idx_changes_notify ON change_events(notify_state, severity);

-- ---------------- 반복 루틴 ----------------
-- 루틴마다 DO 를 만들지 않는다. Agenda 알람 하나가 가장 이른 next_run_at 에 깨어난다.
CREATE TABLE routines (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('notify','task')),
  action        TEXT NOT NULL,             -- notify: message, task: daily_plan|week_plan|briefing|calendar_week|automation_report|reminders_review|fixedcost_check
  message       TEXT,
  schedule_json TEXT NOT NULL,
  timezone      TEXT NOT NULL DEFAULT 'Asia/Seoul',
  paused        INTEGER NOT NULL DEFAULT 0,
  next_run_at   TEXT,
  skip_next     INTEGER NOT NULL DEFAULT 0,
  last_run_at   TEXT,
  last_status   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_routines_next ON routines(paused, next_run_at);
-- 회차별 실행 기록. (routine_id, scheduled_for) 가 유일해서 같은 회차는 두 번 돌지 않는다(멱등).
CREATE TABLE routine_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  routine_id    TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  scheduled_for TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('running','done','failed','skipped','missed')),
  started_at    TEXT NOT NULL,
  finished_at   TEXT,
  result_text   TEXT,
  UNIQUE (routine_id, scheduled_for)
);
CREATE INDEX idx_routine_runs_started ON routine_runs(started_at);

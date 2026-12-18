-- 랭 5.0 — 상황을 읽고 먼저 정리하기. 추가만(기존 표·열 변경 없음)

-- ---------------- R50-01 상황 판단 ----------------
-- 규칙이 계산한 후보. dedupe_key(규칙+대상)마다 열린 것은 하나. version_key 가 바뀌면 같은 줄을 다시 계산해 고친다
CREATE TABLE insights (
  id           TEXT PRIMARY KEY,
  rule_id      TEXT NOT NULL,
  dedupe_key   TEXT NOT NULL,
  version_key  TEXT NOT NULL,
  title        TEXT NOT NULL,
  json         TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('open','dismissed','accepted','released')),
  as_of        TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_insights_open ON insights(dedupe_key) WHERE status = 'open';
CREATE INDEX idx_insights_status ON insights(status, updated_at);

-- 거절한 조건(규칙+대상+근거 버전) 30일 억제
CREATE TABLE insight_dismissals (
  condition_key TEXT PRIMARY KEY,
  rule_id       TEXT NOT NULL,
  dismissed_at  TEXT NOT NULL
);

-- ---------------- R50-03 조건부 자동화 ----------------
-- 허용된 trigger·typed conditions·action 만 JSON 으로(임의 코드·URL 없음). last_met: 마지막 평가 결과(가장자리 감지)
CREATE TABLE automations (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  template       TEXT,
  spec_json      TEXT NOT NULL,
  enabled        INTEGER NOT NULL DEFAULT 1,
  cooldown_min   INTEGER NOT NULL DEFAULT 60,
  max_runs       INTEGER,
  run_count      INTEGER NOT NULL DEFAULT 0,
  last_met       INTEGER,
  last_eval_at   TEXT,
  last_fired_at  TEXT,
  running_until  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE TABLE automation_runs (
  id             TEXT PRIMARY KEY,
  automation_id  TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  run_key        TEXT NOT NULL UNIQUE,
  mode           TEXT NOT NULL CHECK (mode IN ('live','dry')),
  outcome        TEXT NOT NULL CHECK (outcome IN ('fired','skipped','failed','approval')),
  detail         TEXT NOT NULL,
  task_id        TEXT,
  at             TEXT NOT NULL
);
CREATE INDEX idx_automation_runs ON automation_runs(automation_id, at);

-- ---------------- R50-04 개인화(관찰은 기본 꺼짐) ----------------
-- 최소 집계만: 무엇을(key) 몇 번, 어느 요일·날짜에. 원문 없음. 확인 전에는 장기 기억에 넣지 않는다
CREATE TABLE observations (
  id           TEXT PRIMARY KEY,
  key          TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL,
  label        TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  days_json    TEXT NOT NULL DEFAULT '[]',
  evidence     TEXT NOT NULL,
  first_at     TEXT NOT NULL,
  last_at      TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('watching','proposed','confirmed','rejected')),
  memory_id    TEXT,
  expires_at   TEXT NOT NULL
);

-- ---------------- R50-05 프로젝트 ----------------
CREATE TABLE projects (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  aliases      TEXT NOT NULL DEFAULT '[]',
  goal_id      TEXT,
  repo         TEXT,
  workflow_key TEXT,
  hq_key       TEXT,
  deploy_url   TEXT,
  docs_json    TEXT NOT NULL DEFAULT '[]',
  next_action  TEXT,
  status       TEXT NOT NULL CHECK (status IN ('active','paused','done')),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
-- 배포·병합·테스트·운영 확인은 따로 기록(하나가 다른 것을 대신하지 않음)
CREATE TABLE project_events (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('commit','merge','test','deploy','ops_check','note')),
  status      TEXT NOT NULL CHECK (status IN ('ok','failed','pending','unknown')),
  ref         TEXT,
  detail      TEXT,
  at          TEXT NOT NULL
);
CREATE INDEX idx_project_events ON project_events(project_id, at);

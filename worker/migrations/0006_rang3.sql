-- 랭 3.0: Task Engine · Connector & Permission Hub · 목표 · 선제적 제안 · 통합 활동 기록
-- 규칙: 기존 테이블은 지우거나 다시 만들지 않는다(새 표만). 시간은 모두 ISO-8601 UTC 문자열.
-- 기존 tasks(승인 카드·리마인더)는 그대로 두고, 장기 작업은 agent_tasks 에 둔다.
-- 승인이 필요한 단계는 기존 tasks 에 승인 카드를 만들고 agent_task_steps.approval_task_id 로 잇는다(A0~A4·승인 API 그대로).

-- ---------------- 장기 작업 ----------------
CREATE TABLE agent_tasks (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',          -- 사용자 요청(가린 뒤, 500자)
  task_type         TEXT NOT NULL,                     -- 계획 템플릿 이름(automation_check, week_schedule …) 또는 ai_plan
  status            TEXT NOT NULL CHECK (status IN ('draft','planning','pending_approval','queued','running','waiting_user','paused','completed','failed','cancelled','expired')),
  priority          INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),  -- 1 높음 · 2 보통 · 3 낮음
  source            TEXT NOT NULL CHECK (source IN ('chat','voice','suggestion','goal','api')),
  parent_task_id    TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL,
  goal_id           TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  started_at        TEXT,
  completed_at      TEXT,
  next_run_at       TEXT,                              -- queued 일 때 Agenda 가 이어서 돌릴 시각
  deadline          TEXT,
  checkpoint_json   TEXT NOT NULL DEFAULT '{}',        -- 마지막으로 끝난 단계·다음 단계·요약(재개 입력)
  current_step      INTEGER NOT NULL DEFAULT 0,        -- 끝난 단계 수
  total_steps       INTEGER NOT NULL DEFAULT 0,
  execution_summary TEXT,
  error_message     TEXT,
  retry_count       INTEGER NOT NULL DEFAULT 0,
  idempotency_key   TEXT NOT NULL UNIQUE,              -- 같은 요청을 두 번 받아도 작업은 하나
  approval_state    TEXT NOT NULL DEFAULT 'none' CHECK (approval_state IN ('none','waiting','approved','rejected')),
  waiting_reason    TEXT,                              -- waiting_user 일 때 무엇을 기다리는지(approval|handoff|confirm|choice)
  lease_until       TEXT,                              -- 실행 중 잠금(두 곳에서 같은 작업을 동시에 돌리지 않음)
  last_activity_at  TEXT NOT NULL
);
CREATE INDEX idx_agent_tasks_status ON agent_tasks(status, next_run_at);
CREATE INDEX idx_agent_tasks_activity ON agent_tasks(last_activity_at);
CREATE INDEX idx_agent_tasks_goal ON agent_tasks(goal_id);

-- 단계: 기존 도구 레지스트리의 도구 하나를 한 번 부른다. (task_id, seq) 유일.
CREATE TABLE agent_task_steps (
  id                TEXT PRIMARY KEY,
  task_id           TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
  seq               INTEGER NOT NULL,
  title             TEXT NOT NULL,
  tool              TEXT NOT NULL,
  args_json         TEXT NOT NULL DEFAULT '{}',
  args_hash        TEXT NOT NULL,                      -- 승인 카드와 실행 인자가 같은지 검증
  run_if            TEXT NOT NULL DEFAULT 'always' CHECK (run_if IN ('always','prev_ok','prev_alert')),  -- prev_ok: 앞 단계가 끝났고 실패·"겹침"이 아님
  risk              TEXT NOT NULL CHECK (risk IN ('A0','A1','A2','A3','A4')),
  requires_approval INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL CHECK (status IN ('pending','running','waiting_approval','waiting_user','done','failed','skipped','cancelled')),
  output_text       TEXT,
  output_json       TEXT,
  error             TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  resumable         INTEGER NOT NULL DEFAULT 1,         -- 다시 돌려도 안전한가(읽기 전용) — 아니면 끊긴 뒤 사용자 확인
  approval_task_id  TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  started_at        TEXT,
  finished_at       TEXT,
  UNIQUE (task_id, seq)
);
CREATE INDEX idx_agent_steps_task ON agent_task_steps(task_id, seq);
CREATE INDEX idx_agent_steps_approval ON agent_task_steps(approval_task_id);

-- ---------------- Connector & Permission Hub ----------------
-- 커넥터 정의는 코드(worker/src/hub/registry.ts)에 있다. 여기에는 사용자가 바꾼 것과 마지막 상태만.
CREATE TABLE connector_state (
  connector_id      TEXT PRIMARY KEY,
  enabled           INTEGER NOT NULL DEFAULT 1,
  last_connected_at TEXT,
  last_checked_at   TEXT,
  last_error        TEXT,
  last_error_at     TEXT,
  updated_at        TEXT NOT NULL
);
-- 작업별 권한: allow(기본 정책대로) · ask(매번 승인) · deny(실행 안 함). A0~A4 보다 넓게 열 수는 없다(코드가 판단).
CREATE TABLE connector_permissions (
  connector_id TEXT NOT NULL,
  action_id    TEXT NOT NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('allow','ask','deny')),
  expires_at   TEXT,                -- 지나면 기본값으로 돌아간다
  once         INTEGER NOT NULL DEFAULT 0,   -- 한 번 쓰면 기본값으로 돌아간다
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (connector_id, action_id)
);

-- ---------------- 목표 ----------------
CREATE TABLE goals (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  category     TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('study','health','money','project','life','general')),
  status       TEXT NOT NULL CHECK (status IN ('active','paused','done','dropped')),
  priority     INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  target_date  TEXT,                 -- YYYY-MM-DD(KST)
  next_action  TEXT,
  completed_at TEXT,
  last_progress_at TEXT              -- 마지막으로 단계가 끝난 시각(정체 감지)
);
CREATE INDEX idx_goals_status ON goals(status, target_date);
-- 진행률은 이 표의 done 수 / 전체 수로만 계산한다(AI 가 만들지 않는다).
CREATE TABLE goal_steps (
  id         TEXT PRIMARY KEY,
  goal_id    TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  title      TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('todo','done','skipped')),
  done_at    TEXT,
  done_by    TEXT CHECK (done_by IN ('user','task')),
  task_id    TEXT REFERENCES agent_tasks(id) ON DELETE SET NULL,
  UNIQUE (goal_id, seq)
);

-- ---------------- 선제적 제안 ----------------
CREATE TABLE suggestions (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,     -- goal_stalled | goal_deadline | task_stuck | automation_failing | fixedcost_up | approval_waiting
  title           TEXT NOT NULL,
  reason          TEXT NOT NULL,     -- 왜 제안하는지(근거 문장)
  source_json     TEXT NOT NULL,     -- 근거 데이터(id·수치, 민감 원문 없음)
  related_goal_id TEXT,
  related_task_id TEXT,
  action_json     TEXT,              -- 수락하면 만들 작업 {template, params}
  priority        INTEGER NOT NULL DEFAULT 2,
  status          TEXT NOT NULL CHECK (status IN ('new','accepted','dismissed','snoozed','expired','converted_to_task')),
  condition_key   TEXT NOT NULL,     -- 같은 조건(같은 대상·같은 데이터 상태) — 거절하면 이 키로 다시 만들지 않는다
  fingerprint     TEXT NOT NULL UNIQUE,
  created_at      TEXT NOT NULL,
  expires_at      TEXT,
  snoozed_until   TEXT,
  decided_at      TEXT
);
CREATE INDEX idx_suggestions_status ON suggestions(status, created_at);
CREATE INDEX idx_suggestions_condition ON suggestions(condition_key, status);

-- ---------------- 통합 활동 기록(감사) ----------------
-- 요청·작업 생성·계획·도구·승인/거절·결과·실패·재시도·재개·제안·사용자 개입. 요약은 가린 뒤 저장(redact + 번호 가림).
CREATE TABLE activity_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  kind          TEXT NOT NULL,
  actor         TEXT NOT NULL CHECK (actor IN ('user','rang','system')),
  task_id       TEXT,
  step_id       TEXT,
  goal_id       TEXT,
  suggestion_id TEXT,
  tool          TEXT,
  summary       TEXT NOT NULL
);
CREATE INDEX idx_activity_at ON activity_log(at);
CREATE INDEX idx_activity_task ON activity_log(task_id, at);
CREATE INDEX idx_activity_kind ON activity_log(kind, at);

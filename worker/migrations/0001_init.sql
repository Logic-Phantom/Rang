-- 랭 D1 초기 스키마. 시간은 모두 ISO-8601 UTC 문자열.

-- 세션: AutoMateHQ admin_sessions 와 같은 구조(토큰은 SHA-256 해시만 저장)
CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,
  csrf_token   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip_hash      TEXT,
  persistent   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

-- 로그인 시도 제한
CREATE TABLE login_attempts (
  client_key TEXT NOT NULL,
  at         TEXT NOT NULL
);
CREATE INDEX idx_login_attempts ON login_attempts(client_key, at);

-- 기억: 내가 말했거나 확인한 것만. AI 추론은 저장하지 않는다.
CREATE TABLE memories (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('preference','person','plan','fact')),
  text       TEXT NOT NULL,
  source     TEXT NOT NULL CHECK (source IN ('user_said','user_confirmed')),
  pinned     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_memories_pinned ON memories(pinned, updated_at);

-- 작업(예약 알림·승인 대기·실행 기록)
CREATE TABLE tasks (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('planned','awaiting_approval','running','done','failed','cancelled')),
  risk        TEXT NOT NULL CHECK (risk IN ('A0','A1','A2','A3','A4')),
  tool        TEXT NOT NULL,
  plan_json   TEXT NOT NULL,
  result_json TEXT,
  what        TEXT NOT NULL,
  target      TEXT NOT NULL,
  reversible  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  due_at      TEXT
);
CREATE INDEX idx_tasks_due ON tasks(status, due_at);
CREATE INDEX idx_tasks_created ON tasks(created_at);

CREATE TABLE task_events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  at      TEXT NOT NULL,
  kind    TEXT NOT NULL,
  text    TEXT NOT NULL
);
CREATE INDEX idx_task_events_task ON task_events(task_id, at);

-- 대화: 원문은 7일 뒤 지우고 일자별 요약만 남긴다
CREATE TABLE conversation_turns (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user','rang')),
  text       TEXT NOT NULL,
  intent     TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_turns_day ON conversation_turns(day);
CREATE TABLE conversation_days (
  day       TEXT PRIMARY KEY,
  turns     INTEGER NOT NULL,
  summary   TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 보유 종목: 행 전체를 AES-GCM 암호문 하나로 저장(코드·수량·평단 모두 평문으로 남기지 않음)
CREATE TABLE holdings (
  id         TEXT PRIMARY KEY,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 웹 푸시
CREATE TABLE push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  p256dh     TEXT,
  auth       TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE notifications (
  id           TEXT PRIMARY KEY,
  body         TEXT NOT NULL,
  url          TEXT,
  created_at   TEXT NOT NULL,
  delivered_at TEXT
);

-- 설정·연동 토큰(암호문) 등 키-값
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 무료 한도 예산(하루 단위, 태평양시 자정 기준이 아닌 KST 날짜로 집계하고 Gemini는 별도 표기)
CREATE TABLE usage_daily (
  day             TEXT PRIMARY KEY,
  neurons         REAL NOT NULL DEFAULT 0,
  gemini_requests INTEGER NOT NULL DEFAULT 0,
  chats           INTEGER NOT NULL DEFAULT 0,
  fetches         INTEGER NOT NULL DEFAULT 0
);

-- 감사 기록: 승인·실행·거절. 민감값은 남기지 않는다(redact.ts).
CREATE TABLE audit_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       TEXT NOT NULL,
  action   TEXT NOT NULL,
  target   TEXT,
  detail   TEXT
);
CREATE INDEX idx_audit_at ON audit_log(at);

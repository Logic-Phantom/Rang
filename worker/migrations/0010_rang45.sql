-- 랭 4.5 — 한 번 입력한 정보를 다시 설명하지 않게 만들기. 추가만(기존 표·열 변경 없음)

-- ---------------- R45-01 Inbox 다중 등록 ----------------
-- 원본 한 건 → 여러 목적지. link_key(원본·목적지·변형)로 중복 등록을 막고, 단계별 상태로 부분 실패를 재개한다
CREATE TABLE inbox_links (
  id          TEXT PRIMARY KEY,
  inbox_id    TEXT NOT NULL REFERENCES inbox_items(id) ON DELETE CASCADE,
  target      TEXT NOT NULL CHECK (target IN ('life','memory','reminder','price','date','calendar')),
  link_key    TEXT NOT NULL UNIQUE,
  status      TEXT NOT NULL CHECK (status IN ('pending','done','awaiting_approval','failed','rejected','removed')),
  result_id   TEXT,
  card_id     TEXT,
  error       TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_inbox_links_inbox ON inbox_links(inbox_id);
CREATE INDEX idx_inbox_links_result ON inbox_links(result_id);

-- ---------------- R45-03 연속 대화 ----------------
-- 로그인 세션(해시)별 최근 목록(안정 ID 순서)·선택 대상·초안 변경값·미결 조건·버전·만료
CREATE TABLE dialog_drafts (
  session_key   TEXT PRIMARY KEY,
  list_json     TEXT NOT NULL DEFAULT '[]',
  selected_ref  TEXT,
  draft_json    TEXT,
  pending_json  TEXT,
  version       INTEGER NOT NULL DEFAULT 0,
  expires_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- ---------------- R45-04 통합 알림 ----------------
-- 같은 원인(cause_key)은 열린 사건 하나로 묶는다. P0 긴급 · P1 중요 · P2 묶음 · P3 앱 안 · P4 기록만
CREATE TABLE alert_items (
  id             TEXT PRIMARY KEY,
  cause_key      TEXT NOT NULL,
  kind           TEXT NOT NULL,
  priority       TEXT NOT NULL CHECK (priority IN ('P0','P1','P2','P3','P4')),
  title          TEXT NOT NULL,
  detail         TEXT,
  source_refs    TEXT NOT NULL DEFAULT '[]',
  due_at         TEXT,
  status         TEXT NOT NULL CHECK (status IN ('open','snoozed','resolved','dismissed','handled')),
  snooze_until   TEXT,
  first_at       TEXT NOT NULL,
  last_at        TEXT NOT NULL,
  occurrences    INTEGER NOT NULL DEFAULT 1,
  delivered_at   TEXT,
  delivery_error TEXT,
  ignored_count  INTEGER NOT NULL DEFAULT 0,
  task_id        TEXT
);
CREATE UNIQUE INDEX idx_alert_items_cause_open ON alert_items(cause_key) WHERE status IN ('open','snoozed');
CREATE INDEX idx_alert_items_status ON alert_items(status, last_at);

-- 종류 끄기·중요도 조정
CREATE TABLE alert_prefs (
  kind        TEXT PRIMARY KEY,
  muted       INTEGER NOT NULL DEFAULT 0,
  priority    TEXT CHECK (priority IN ('P0','P1','P2','P3','P4')),
  updated_at  TEXT NOT NULL
);

-- 저녁 정리(하루 하나. 다시 만들어도 같은 줄을 고친다 → 작업·알림 중복 0)
CREATE TABLE evening_reviews (
  day         TEXT PRIMARY KEY,
  json        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

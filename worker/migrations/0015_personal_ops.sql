-- 개인 운영 레이어(D-67): 통합 액션 인박스 · 결정과 약속. 추가만(기존 행의 상태는 바꾸지 않는다)

-- 인박스는 새 표가 아니라 alert_items 를 그대로 쓴다. 읽음·진행 중·사용자가 정한 중요도·민감도만 더한다
ALTER TABLE alert_items ADD COLUMN read_at TEXT;
ALTER TABLE alert_items ADD COLUMN started_at TEXT;
ALTER TABLE alert_items ADD COLUMN user_importance TEXT CHECK (user_importance IN ('urgent','high','normal','low'));
ALTER TABLE alert_items ADD COLUMN sensitivity TEXT CHECK (sensitivity IN ('normal','private'));

-- 카드 상태가 바뀐 이력(내용은 담지 않는다)
CREATE TABLE alert_history (
  id          TEXT PRIMARY KEY,
  alert_id    TEXT NOT NULL,
  at          TEXT NOT NULL,
  actor       TEXT NOT NULL CHECK (actor IN ('user','system')),
  from_state  TEXT NOT NULL,
  to_state    TEXT NOT NULL,
  note        TEXT
);
CREATE INDEX idx_alert_history_alert ON alert_history(alert_id, at);

-- 결정: 제목·내용·이유·프로젝트는 암호화(payload_enc)
CREATE TABLE decisions (
  id             TEXT PRIMARY KEY,
  status         TEXT NOT NULL CHECK (status IN ('candidate','decided','review','superseded')),
  payload_enc    TEXT NOT NULL,
  sensitivity    TEXT NOT NULL CHECK (sensitivity IN ('normal','private')),
  review_date    TEXT,
  decided_at     TEXT,
  superseded_by  TEXT,
  notice_key     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  status_at      TEXT NOT NULL
);
CREATE INDEX idx_decisions_review ON decisions(status, review_date);

-- 약속·할 일
CREATE TABLE commitments (
  id             TEXT PRIMARY KEY,
  status         TEXT NOT NULL CHECK (status IN ('planned','doing','waiting','hold','done','cancelled')),
  payload_enc    TEXT NOT NULL,
  sensitivity    TEXT NOT NULL CHECK (sensitivity IN ('normal','private')),
  due_date       TEXT,
  review_date    TEXT,
  done_at        TEXT,
  notice_key     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  status_at      TEXT NOT NULL
);
CREATE INDEX idx_commitments_due ON commitments(status, due_date, review_date);

-- 결정·약속이 바뀌기 전 값(암호화). 원본을 지우면 함께 지운다
CREATE TABLE record_history (
  id           TEXT PRIMARY KEY,
  record_kind  TEXT NOT NULL CHECK (record_kind IN ('decision','commitment')),
  record_id    TEXT NOT NULL,
  at           TEXT NOT NULL,
  action       TEXT NOT NULL,
  payload_enc  TEXT NOT NULL
);
CREATE INDEX idx_record_history_record ON record_history(record_id, at);

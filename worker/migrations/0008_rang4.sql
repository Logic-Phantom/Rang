-- 랭 4.0: 개인 생활 정보(Personal Inbox · 생활 장부 · 가격 감시 · 사람과 중요한 날짜 · 생활 알림 지문)
-- 규칙: 기존 표는 건드리지 않는다(새 표만). 시각은 ISO-8601 UTC 문자열, 달력 날짜(만료일·생일·결제일)는 'YYYY-MM-DD'(Asia/Seoul 기준 날짜).
-- 금액은 정수 최소 단위(KRW 원, USD 센트) + 통화. 업체명·상품명·금액·메모·근거 인용은 payload_enc(AES-GCM, 기존 RANG_ENCRYPTION_KEY)에만 둔다.
-- 평문 열은 일정 계산·목록에 필요한 최소값(종류·상태·다음 날짜·알림 정책)뿐이다.

-- ---------------- Personal Inbox ----------------
-- 모든 생활 정보가 들어오는 하나의 입구. 사용자가 확인해야 장부·기억·일정·가격 감시로 옮겨진다(linked).
CREATE TABLE inbox_items (
  id               TEXT PRIMARY KEY,
  status           TEXT NOT NULL CHECK (status IN ('new','processing','classified','needs_confirmation','linked','archived','failed')),
  source_type      TEXT NOT NULL CHECK (source_type IN ('text','url','image','pdf','file','email','voice','share','chat')),
  -- 정규화 URL 또는 메일 참조(도메인·메시지 ID). 원문·개인 번호는 넣지 않는다
  source_reference TEXT,
  kind             TEXT NOT NULL,
  -- 중복 판단 키(정규화 URL·파일 SHA-256·본문 지문의 해시)
  dedupe_key       TEXT,
  payload_enc      TEXT NOT NULL,
  -- 이 시각이 지나면 payload 안의 원문 텍스트를 지운다(추출값·근거는 남김)
  raw_expires_at   TEXT,
  linked_type      TEXT CHECK (linked_type IS NULL OR linked_type IN ('life','memory','reminder','price','date','calendar')),
  linked_id        TEXT,
  error            TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_inbox_status ON inbox_items(status, created_at);
CREATE INDEX idx_inbox_dedupe ON inbox_items(dedupe_key);

-- ---------------- 생활 장부(Life Admin) ----------------
-- 7종을 한 표에 둔다. 종류별 필드는 payload_enc 안 JSON.
CREATE TABLE life_records (
  id               TEXT PRIMARY KEY,
  life_kind        TEXT NOT NULL CHECK (life_kind IN ('subscription','insurance','contract','purchase','delivery','vehicle','document')),
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','archived')),
  -- 다음 중요 날짜(달력 날짜, KST)와 그 날짜의 의미(renewal·payment·warranty_end 등 고정 키)
  next_due_date    TEXT,
  next_due_label   TEXT,
  -- 알림 시점(며칠 전, JSON 배열). NULL 이면 종류별 기본값
  alert_offsets    TEXT,
  source_type      TEXT NOT NULL,
  source_reference TEXT,
  -- 고정비(MorningBrief, 읽기 전용)에 같은 항목이 있으면 그 이름 키로 참조만 한다(금액 복사 안 함)
  fixedcost_ref    TEXT,
  inbox_id         TEXT,
  payload_enc      TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_life_due ON life_records(status, next_due_date);
CREATE INDEX idx_life_kind ON life_records(life_kind, status);

-- ---------------- 사람 · 중요한 날짜 ----------------
-- 사용자가 직접 말하거나 승인한 사람만. 이름·메모는 암호문.
CREATE TABLE people (
  id                TEXT PRIMARY KEY,
  relationship_type TEXT NOT NULL CHECK (relationship_type IN ('family','spouse','friend','colleague','acquaintance','custom')),
  payload_enc       TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE TABLE important_dates (
  id            TEXT PRIMARY KEY,
  person_id     TEXT REFERENCES people(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('birthday','anniversary','appointment','event','gift_prep','custom')),
  calendar_type TEXT NOT NULL DEFAULT 'solar' CHECK (calendar_type IN ('solar','lunar')),
  month         INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  day           INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
  -- 한 번만 있는 날짜(약속 등)는 연도를 둔다. 매년 반복이면 NULL 가능
  year          INTEGER,
  repeat_yearly INTEGER NOT NULL DEFAULT 1,
  -- 음력 날짜의 올해 양력 날짜(사용자가 알려 준 값). 변환표를 쓰지 않는다(D-44)
  solar_override TEXT,
  alert_offsets TEXT,
  payload_enc   TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_dates_person ON important_dates(person_id);

-- ---------------- 가격 감시 ----------------
CREATE TABLE price_watch_items (
  id                TEXT PRIMARY KEY,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  url               TEXT NOT NULL,
  domain            TEXT NOT NULL,
  check_hours       INTEGER NOT NULL DEFAULT 24 CHECK (check_hours >= 24),
  currency          TEXT NOT NULL DEFAULT 'KRW',
  target_minor      INTEGER,
  -- 마지막으로 "성공한" 확인 값. 실패해도 덮어쓰지 않는다
  last_price_minor  INTEGER,
  last_ship_minor   INTEGER,
  last_in_stock     INTEGER,
  last_ok_at        TEXT,
  last_try_at       TEXT,
  last_result       TEXT,
  fail_count        INTEGER NOT NULL DEFAULT 0,
  etag              TEXT,
  last_modified     TEXT,
  next_check_at     TEXT,
  source_type       TEXT NOT NULL,
  source_reference  TEXT,
  payload_enc       TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_price_next ON price_watch_items(status, next_check_at);
CREATE TABLE price_observations (
  id          TEXT PRIMARY KEY,
  item_id     TEXT NOT NULL REFERENCES price_watch_items(id) ON DELETE CASCADE,
  observed_at TEXT NOT NULL,
  price_minor INTEGER NOT NULL,
  ship_minor  INTEGER,
  in_stock    INTEGER,
  method      TEXT NOT NULL CHECK (method IN ('jsonld','meta','manual'))
);
CREATE INDEX idx_price_obs ON price_observations(item_id, observed_at);

-- ---------------- 생활 알림 지문 ----------------
-- change_events 의 category CHECK 에 생활 분류가 없어 기존 표를 고치지 않고 지문 표를 따로 둔다.
-- 같은 지문(life:{id}:{milestone}:{date} 등)은 다시 알리지 않는다.
CREATE TABLE life_alerts (
  fingerprint TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  ref_id      TEXT,
  due_date    TEXT,
  created_at  TEXT NOT NULL,
  sent_at     TEXT
);
CREATE INDEX idx_life_alerts_created ON life_alerts(created_at);

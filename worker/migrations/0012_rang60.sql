-- 랭 6.0 — 장기 기록을 다음 행동으로 연결하기. 추가만(기존 표·열 변경 없음)

-- ---------------- R60-01 월별 최소 집계 ----------------
-- 원문(실행·알림 90일, 작업 180일)이 지워진 뒤에도 연간 보고서를 만들 최소 수치. 달·항목마다 한 줄(다시 계산하면 같은 줄을 고친다).
-- 이름·원문은 넣지 않는다. 물건·자동화는 id 로만 두고, 원본이 지워지면 그 기여분도 지운다. 수치는 암호문
CREATE TABLE monthly_rollups (
  id             TEXT PRIMARY KEY,          -- '{YYYY-MM}:{section}'
  month          TEXT NOT NULL,
  section        TEXT NOT NULL,
  payload_enc    TEXT NOT NULL,
  -- 실제로 모은 범위(중도 시작·부분 수집 표시)
  coverage_from  TEXT NOT NULL,
  coverage_to    TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX idx_rollups_month ON monthly_rollups(month);

-- ---------------- R60-02 목표 단계의 소요·마감·근거 ----------------
-- 단계(마일스톤)마다 남은 소요(분)·마감·완료 근거. 기존 goal_steps 는 그대로 둔다
CREATE TABLE goal_step_meta (
  step_id       TEXT PRIMARY KEY REFERENCES goal_steps(id) ON DELETE CASCADE,
  estimate_min  INTEGER,
  due_date      TEXT,
  evidence      TEXT,
  updated_at    TEXT NOT NULL
);

-- ---------------- R60-03 관계 ----------------
-- 유형·양 끝·근거·확인 여부·유효기간만. 이름이 같다는 이유로 만들지 않는다. state='cut' 은 원래 있던 연결을 사용자가 끊은 표시
CREATE TABLE relations (
  id          TEXT PRIMARY KEY,
  rel_type    TEXT NOT NULL,
  a_type      TEXT NOT NULL,
  a_id        TEXT NOT NULL,
  b_type      TEXT NOT NULL,
  b_id        TEXT NOT NULL,
  evidence    TEXT NOT NULL,
  confirmed   INTEGER NOT NULL DEFAULT 0,
  state       TEXT NOT NULL DEFAULT 'linked' CHECK (state IN ('linked','cut')),
  valid_until TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (rel_type, a_type, a_id, b_type, b_id)
);
CREATE INDEX idx_relations_a ON relations(a_type, a_id);
CREATE INDEX idx_relations_b ON relations(b_type, b_id);

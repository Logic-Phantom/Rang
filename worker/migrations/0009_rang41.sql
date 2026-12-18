-- 랭 4.1: 맡긴 작업을 믿고 확인할 수 있게(실행 검증·단계 의존성·스케줄 복구·데이터 최신성·백업)
-- 규칙: 기존 표의 열·제약은 바꾸지 않는다. 열 추가(NULL 허용 또는 기본값)와 새 표만. 시각은 ISO-8601 UTC.
-- 롤백: 기능 플래그(settings 'rang6.features')로 새 쓰기를 멈추면 기존 코드 경로가 그대로 동작한다(새 열은 무시됨).

-- ---------------- R41-01 단계 의존성·검증 ----------------
-- depends_on: 선행 단계 seq 의 JSON 배열(NULL = 이전 run_if 방식 그대로)
ALTER TABLE agent_task_steps ADD COLUMN depends_on TEXT;
-- required: 최종 결과 계산에 들어가는 단계(1) / 있으면 좋은 단계(0)
ALTER TABLE agent_task_steps ADD COLUMN required INTEGER NOT NULL DEFAULT 1;
-- 이 단계가 실패·거절됐을 때: block = 이 단계에 의존하는 단계만 막음, stop = 작업 전체 멈춤
ALTER TABLE agent_task_steps ADD COLUMN on_failure TEXT NOT NULL DEFAULT 'block';
ALTER TABLE agent_task_steps ADD COLUMN on_rejected TEXT NOT NULL DEFAULT 'block';
-- 검증 상태: not_needed(읽기) | pending | verified | mismatch | unknown | blocked
ALTER TABLE agent_task_steps ADD COLUMN verify_status TEXT;
ALTER TABLE agent_task_steps ADD COLUMN verify_detail TEXT;
-- 작업 최종 결과: succeeded | partial | rejected | failed | unknown | cancelled (상태 11종과 별개)
ALTER TABLE agent_tasks ADD COLUMN outcome TEXT;

-- 승인 카드(기존 tasks 표)의 묶음 정보: 카드에 보인 인자 해시·대상·대상 버전·만료·실행 후 검증
ALTER TABLE tasks ADD COLUMN args_hash TEXT;
ALTER TABLE tasks ADD COLUMN target_ref TEXT;
ALTER TABLE tasks ADD COLUMN target_version TEXT;
ALTER TABLE tasks ADD COLUMN expires_at TEXT;
ALTER TABLE tasks ADD COLUMN verify_status TEXT;
ALTER TABLE tasks ADD COLUMN verify_detail TEXT;
-- 카드를 만든 로그인 세션(해시). 음성 승인은 같은 세션에서만(다른 세션 재사용 차단)
ALTER TABLE tasks ADD COLUMN origin_session TEXT;

-- 외부 효과 장부: 외부 쓰기 요청마다 1행(effect_key 유일). 응답이 끊기면 재실행 전에 이 키로 먼저 조회해 대조한다.
CREATE TABLE external_effects (
  effect_key     TEXT PRIMARY KEY,
  tool           TEXT NOT NULL,
  card_id        TEXT,
  step_id        TEXT,
  target_ref     TEXT,
  -- requested(보냄) | confirmed(조회로 확인) | absent(조회했더니 없음) | unknown(확인 불가) | failed(거절 응답)
  status         TEXT NOT NULL CHECK (status IN ('requested','confirmed','absent','unknown','failed')),
  external_id    TEXT,
  detail         TEXT,
  requested_at   TEXT NOT NULL,
  resolved_at    TEXT
);
CREATE INDEX idx_effects_card ON external_effects(card_id);

-- ---------------- R41-02 스케줄 복구 ----------------
-- Agenda 가 처리하는 일(리마인더 제외)마다 1행. 알람 하나는 그대로이고, 이 표로 각 일의 기한·실패·잠금을 따로 관리한다.
CREATE TABLE agenda_jobs (
  job             TEXT PRIMARY KEY,
  due_at          TEXT,
  last_run_at     TEXT,
  last_success_at TEXT,
  attempt         INTEGER NOT NULL DEFAULT 0,
  lease_until     TEXT,
  last_error      TEXT,
  -- 반복 실패 격리: 이 시각까지 건너뛴다
  quarantined_until TEXT,
  updated_at      TEXT NOT NULL
);
-- 감시(watchdog) 실행 기록: 누가 깨웠는지(alarm·ensure·scheduled·app), 늦은 작업 수, 가장 오래 늦은 것
CREATE TABLE agenda_watch (
  id          TEXT PRIMARY KEY,
  source      TEXT NOT NULL,
  ran_at      TEXT NOT NULL,
  recovered   INTEGER NOT NULL DEFAULT 0,
  oldest_late_job TEXT,
  oldest_late_ms  INTEGER,
  ok          INTEGER NOT NULL DEFAULT 1,
  error       TEXT
);
CREATE INDEX idx_watch_ran ON agenda_watch(ran_at);

-- 알림 전달 단계: 발송 요청 → 제공자 접수 → 실제 수신(기기 서비스 워커가 내용을 가져간 시각 = 기존 delivered_at)
ALTER TABLE notifications ADD COLUMN push_accepted INTEGER;
ALTER TABLE notifications ADD COLUMN kakao_accepted INTEGER;
ALTER TABLE notifications ADD COLUMN error TEXT;

-- (가격 감시 순환은 0008 의 next_check_at·last_try_at 을 그대로 쓴다)

-- ---------------- R41-04 백업 ----------------
CREATE TABLE backup_log (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('export','restore_preview','restore','delete')),
  scope       TEXT NOT NULL,
  format_version INTEGER NOT NULL,
  counts_json TEXT NOT NULL,
  ok          INTEGER NOT NULL,
  error       TEXT,
  at          TEXT NOT NULL
);

-- ---------------- R41-05 평가 결과 ----------------
CREATE TABLE eval_runs (
  id          TEXT PRIMARY KEY,
  path        TEXT NOT NULL CHECK (path IN ('rules','model')),
  total       INTEGER NOT NULL,
  passed      INTEGER NOT NULL,
  summary_json TEXT NOT NULL,
  at          TEXT NOT NULL
);

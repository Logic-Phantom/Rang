-- 랭 → Claude 맡기기: 랭이 작업을 줄에 세우면, 사용자 PC의 Claude Code(러너)가 가져가 웹(또는 실제 크롬)에서 찾고 결과를 돌려준다.
-- 규칙: 기존 테이블은 건드리지 않는다. 시간은 모두 ISO-8601 UTC 문자열.
CREATE TABLE claude_jobs (
  id           TEXT PRIMARY KEY,
  task_id      TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  mode         TEXT NOT NULL CHECK (mode IN ('web','chrome')),   -- web: 웹 검색·읽기만, chrome: 실제 크롬(확장)으로 읽기·찾기
  prompt       TEXT NOT NULL,                                     -- 사용자가 한 말 그대로(기억·개인 정보는 붙이지 않는다)
  status       TEXT NOT NULL CHECK (status IN ('queued','running','done','failed','expired','cancelled')),
  result_text  TEXT,
  sources_json TEXT NOT NULL DEFAULT '[]',
  error        TEXT,
  created_at   TEXT NOT NULL,
  claimed_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX idx_claude_jobs_status ON claude_jobs(status, created_at);

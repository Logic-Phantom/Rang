-- PC 가 꺼져 있을 때 Claude 클라우드(루틴)로 맡기기(D-28 보완): 열 추가만.
-- executor: 누가 처리하나(pc: PC 러너, cloud: 루틴). 회신은 작업마다 만든 1회용 토큰의 해시로만 확인한다.
ALTER TABLE claude_jobs ADD COLUMN executor TEXT NOT NULL DEFAULT 'pc' CHECK (executor IN ('pc','cloud'));
ALTER TABLE claude_jobs ADD COLUMN callback_token_hash TEXT;
ALTER TABLE claude_jobs ADD COLUMN callback_expires_at TEXT;
ALTER TABLE claude_jobs ADD COLUMN session_url TEXT;

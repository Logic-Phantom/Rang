-- 작업함에서 바로 맡기기(D-66): 열 추가만. 기존 행은 지금처럼 대화·승인 카드에서 온 일로 본다.
-- origin: 어디서 맡겼나(chat: 대화·승인 카드, capture: 작업함의 맡기기 칸)
-- queue_expires_at: PC 러너를 기다리는 기한. 비어 있으면 지금처럼 30분
ALTER TABLE claude_jobs ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat' CHECK (origin IN ('chat','capture'));
ALTER TABLE claude_jobs ADD COLUMN queue_expires_at TEXT;

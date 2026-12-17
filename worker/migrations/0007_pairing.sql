-- 기기 연결(QR): 로그인 화면의 "QR로 로그인"(login)과 콘솔의 "휴대폰으로 이어서"(handoff)가 같이 쓴다.
-- 비밀은 SHA-256 해시만 저장한다(원문은 요청한 기기·QR 에만 있다). 행은 만료(최대 120초) 뒤 정리 때 지운다.
-- login: 세션은 poll_secret 을 가진 요청 기기만 받는다. QR 을 스캔한 쪽(로그인된 휴대폰)은 승인 버튼만 누른다.
-- handoff: QR 프래그먼트(#)의 claim_secret 으로 1회만 비persistent 세션을 받는다.
CREATE TABLE pairings (
  id                TEXT PRIMARY KEY,                  -- 랜덤 공개 ID(QR 에 들어감)
  kind              TEXT NOT NULL CHECK (kind IN ('login','handoff')),
  poll_secret_hash  TEXT,                              -- login: 요청 기기만 가진 비밀의 해시
  claim_secret_hash TEXT,                              -- handoff: QR 안 1회용 비밀의 해시
  status            TEXT NOT NULL CHECK (status IN ('pending','approved','consumed','denied','expired')),
  persistent        INTEGER NOT NULL DEFAULT 0,        -- login: 요청 기기가 고른 "로그인 유지"
  created_at        TEXT NOT NULL,
  expires_at        TEXT NOT NULL,
  requester_ip_hash TEXT,                              -- clientKey(IP 해시 앞 24자). IP 원문은 저장하지 않는다
  requester_ua      TEXT,                              -- 기기 요약("Chrome · Windows"). UA 원문은 저장하지 않는다
  approved_at       TEXT
);
CREATE INDEX idx_pairings_expires ON pairings(expires_at);

-- 랭이 사용자에 대해 아는 것(DECISIONS D-29): 공개 포트폴리오·기술 블로그·GitHub 공개 저장소, 그리고 매일의 아침 브리핑·HQ 기록.
-- 출처 주소는 저장소가 아니라 settings('knowledge.sources')에 둔다(공개 저장소에 개인 주소를 넣지 않음).
CREATE TABLE knowledge_docs (
  id         TEXT PRIMARY KEY,            -- '<source>:<ref>'
  source     TEXT NOT NULL CHECK (source IN ('portfolio','blog','github','morningbrief','hq')),
  title      TEXT NOT NULL,
  url        TEXT,
  body       TEXT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '',   -- 공백 구분(언어·카테고리·주제)
  doc_date   TEXT,                       -- 글 날짜·마지막 푸시·스냅샷 날짜
  hash       TEXT NOT NULL,              -- 원본이 바뀌었는지(README 다시 읽을지) 판단
  fetched_at TEXT NOT NULL
);
CREATE INDEX idx_knowledge_source ON knowledge_docs(source, doc_date);

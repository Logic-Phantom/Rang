-- 내 정보 출처에 Google 드라이브(읽기 전용) 추가(D-29). SQLite 는 CHECK 를 바꿀 수 없어 표를 새로 만들어 옮긴다.
CREATE TABLE knowledge_docs_new (
  id         TEXT PRIMARY KEY,
  source     TEXT NOT NULL CHECK (source IN ('portfolio','blog','github','morningbrief','hq','gdrive')),
  title      TEXT NOT NULL,
  url        TEXT,
  body       TEXT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '',
  doc_date   TEXT,
  hash       TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
INSERT INTO knowledge_docs_new SELECT id, source, title, url, body, tags, doc_date, hash, fetched_at FROM knowledge_docs;
DROP TABLE knowledge_docs;
ALTER TABLE knowledge_docs_new RENAME TO knowledge_docs;
CREATE INDEX idx_knowledge_source ON knowledge_docs(source, doc_date);

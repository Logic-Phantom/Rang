-- 로컬 데모 전용 예제(R60-03): “배포 완료, 병합 미확인, 운영 쓰기 미검증”이 동시에 있는 프로젝트.
-- scripts/dev.mjs demo 가 로컬 rang-demo 에만 넣는다. 이미 있으면 그대로 둔다. 실제 이름·저장소가 아니다.
INSERT OR IGNORE INTO goals (id, title, description, category, status, priority, created_at, updated_at, target_date) VALUES ('goal_demo_handoff', '메모 앱 첫 공개', '', 'project', 'active', 2, '2026-12-01T01:00:00.000Z', '2026-12-16T01:00:00.000Z', '2027-01-15');
INSERT OR IGNORE INTO goal_steps (id, goal_id, seq, title, status, done_at, done_by) VALUES ('gs_demo_1', 'goal_demo_handoff', 1, '목록과 검색 화면', 'done', '2026-12-10T01:00:00.000Z', 'user');
INSERT OR IGNORE INTO goal_steps (id, goal_id, seq, title, status) VALUES ('gs_demo_2', 'goal_demo_handoff', 2, '운영에서 저장·삭제 확인', 'todo');
INSERT OR IGNORE INTO goal_steps (id, goal_id, seq, title, status) VALUES ('gs_demo_3', 'goal_demo_handoff', 3, '공개 안내 글', 'todo');
INSERT OR IGNORE INTO goal_step_meta (step_id, estimate_min, due_date, evidence, updated_at) VALUES ('gs_demo_1', 240, NULL, '데모 화면에서 직접 확인', '2026-12-10T01:00:00.000Z');
INSERT OR IGNORE INTO goal_step_meta (step_id, estimate_min, due_date, evidence, updated_at) VALUES ('gs_demo_2', 60, '2026-12-17', NULL, '2026-12-16T01:00:00.000Z');
INSERT OR IGNORE INTO projects (id, name, aliases, goal_id, repo, deploy_url, docs_json, next_action, status, created_at, updated_at) VALUES ('pj_demo_handoff', '메모 앱 예제', '["메모 앱"]', 'goal_demo_handoff', 'example/memo-app', 'https://memo.example.com/', '[{"title":"설계 메모","url":"https://memo.example.com/design"}]', '운영 시험 계정으로 저장·삭제 한 번씩 확인', 'active', '2026-12-01T01:00:00.000Z', '2026-12-16T09:00:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_1', 'pj_demo_handoff', 'commit', 'ok', 'a1b2c3d', '검색 화면 추가', '2026-12-16T05:00:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_2', 'pj_demo_handoff', 'test', 'ok', 'npm test', '42개 통과, 0개 실패', '2026-12-16T06:00:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_3', 'pj_demo_handoff', 'deploy', 'ok', 'https://memo.example.com/', '배포 완료', '2026-12-16T08:00:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_4', 'pj_demo_handoff', 'merge', 'unknown', NULL, '기본 브랜치에 들어갔는지 확인 못 함', '2026-12-16T08:10:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_5', 'pj_demo_handoff', 'ops_check', 'unknown', NULL, '운영 쓰기 미검증(화면 열림만 확인)', '2026-12-16T08:20:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_6', 'pj_demo_handoff', 'note', 'ok', 'handoff:branch', 'feat/search', '2026-12-16T08:30:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_7', 'pj_demo_handoff', 'note', 'ok', 'handoff:file', 'src/Search.tsx, worker/search.ts', '2026-12-16T08:30:00.000Z');
INSERT OR IGNORE INTO project_events (id, project_id, kind, status, ref, detail, at) VALUES ('pe_demo_8', 'pj_demo_handoff', 'note', 'ok', 'handoff:done_when', '운영에서 메모를 저장하고 지운 뒤 목록에서 사라짐', '2026-12-16T08:30:00.000Z');

#!/usr/bin/env node
// 랭 → Claude 러너(DECISIONS D-28). 이 PC 에서 돌며 랭이 줄에 세운 일을 가져와 Claude Code 로 처리하고 결과를 돌려준다.
//
//   npm run runner              # 계속 돌기(서버가 20초까지 일을 기다려 주는 롱 폴링 → 맡기면 1~2초 안에 시작)
//   npm run runner -- --once    # 한 번만 묻고 끝(시험용)
//   npm run runner -- --setup   # 설정 파일 위치·상태만 보여 주기(토큰은 출력하지 않음)
//   npm run runner -- --login   # 러너가 쓰는 Claude 로 구독 로그인(만료됐을 때. 브라우저가 열린다)
//
// 설정: %USERPROFILE%\.rang\runner.json  { "baseUrl": "https://…workers.dev", "token": "…" }  (저장소 밖. 토큰은 RANG_RUNNER_TOKEN 비밀과 같은 값)
//       또는 환경 변수 RANG_URL, RANG_RUNNER_TOKEN. Claude 실행 파일은 CLAUDE_BIN → PATH 의 claude → Claude 앱에 들어 있는 최신 claude.exe 순으로 찾는다.
//
// 안전:
// - 웹 모드: WebSearch·WebFetch 만 허용(dontAsk: 나머지 도구는 묻지 않고 거부). 파일·명령 실행 없음.
// - 크롬 모드: + 실제 크롬(Claude in Chrome). 자바스크립트 실행·파일 올리기는 막고, 읽기·찾기만 하라고 지시한다.
// - 빈 작업 폴더에서 실행해 저장소·CLAUDE.md·개인 설정을 읽지 않는다. 동시에 두 일까지, 한 일이 10분 넘으면 끊는다.
// - Claude 로그인이 만료되면 일을 받지 않고 랭에 알린다. 랭은 그동안 클라우드의 Claude 에게 묻는다. 다시 로그인하면 1분 안에 스스로 이어 간다.
// - 유료 API 키(ANTHROPIC_API_KEY 등)는 Claude 에 넘기지 않는다. 구독 로그인만 쓴다(claude-env.mjs).
// - 오류가 이어지면 30초 → 최대 5분으로 늦추고, 토큰이 3번 거부되면 멈춘다(무한 재시도 금지).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeEnv } from './claude-env.mjs';
import { checkLogin, claudeArgs, findClaude, isLoginError } from './claude-cli.mjs';

const POLL_MS = 30_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const JOB_TIMEOUT_MS = 10 * 60_000;
/** 로그인 확인 간격: 평소, 만료됐을 때 */
const LOGIN_CHECK_MS = 30 * 60_000;
const LOGIN_RETRY_MS = 60_000;
const CONFIG = join(homedir(), '.rang', 'runner.json');
const WORK = join(tmpdir(), 'rang-claude-runner');
const LOCK = join(WORK, 'runner.lock');

const args = new Set(process.argv.slice(2));
const log = (...m) => console.log(new Date().toISOString().slice(11, 19), ...m);

function loadConfig() {
  let file = {};
  if (existsSync(CONFIG)) {
    try {
      file = JSON.parse(readFileSync(CONFIG, 'utf8'));
    } catch {
      throw new Error(`설정 파일을 읽지 못했습니다: ${CONFIG}`);
    }
  }
  const baseUrl = (process.env.RANG_URL || file.baseUrl || '').replace(/\/+$/, '');
  const token = process.env.RANG_RUNNER_TOKEN || file.token || '';
  return { baseUrl, token };
}

/** 결과 글에서 출처(https) 뽑기 */
export function sourcesOf(text) {
  const out = [];
  for (const m of text.matchAll(/https:\/\/[^\s)<>\]"'`]+/g)) {
    const href = m[0].replace(/[.,;:]+$/, '');
    if (!out.some((s) => s.href === href)) out.push({ href });
    if (out.length >= 8) break;
  }
  return out;
}

function runClaude(bin, job) {
  return new Promise((resolve) => {
    const child = spawn(bin, claudeArgs(job), { cwd: WORK, windowsHide: true, env: claudeEnv(process.env) });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, error: '10분 안에 끝나지 않아 멈춤' });
    }, JOB_TIMEOUT_MS);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `Claude 를 실행하지 못함: ${e.message}` });
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        const text = String(j.result ?? '').trim();
        if (j.is_error || !text) return resolve({ ok: false, error: (text || '빈 결과').slice(0, 300) });
        resolve({ ok: true, text, sources: sourcesOf(text) });
      } catch {
        resolve({ ok: false, error: (err || out || '결과를 읽지 못함').trim().slice(0, 300) });
      }
    });
  });
}

async function call(cfg, path, body) {
  const res = await fetch(`${cfg.baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify(body ?? {}),
  });
  if (res.status === 401) {
    const e = new Error('UNAUTHORIZED');
    e.code = 401;
    throw e;
  }
  if (!res.ok && res.status !== 409) throw new Error(`HTTP ${res.status}`);
  return res.json().catch(() => ({}));
}

function takeLock() {
  mkdirSync(WORK, { recursive: true });
  if (existsSync(LOCK)) {
    const pid = Number(readFileSync(LOCK, 'utf8'));
    try {
      if (pid) {
        process.kill(pid, 0);
        throw new Error(`러너가 이미 돌고 있습니다(pid ${pid}).`);
      }
    } catch (e) {
      if (e.message.startsWith('러너가')) throw e;
    }
  }
  writeFileSync(LOCK, String(process.pid));
  const release = () => {
    try {
      rmSync(LOCK);
    } catch {
      /* 이미 없음 */
    }
  };
  process.on('exit', release);
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
}

async function main() {
  const cfg = loadConfig();
  const bin = findClaude();
  if (args.has('--setup')) {
    console.log(`설정 파일: ${CONFIG} ${existsSync(CONFIG) ? '(있음)' : '(없음)'}`);
    console.log(`랭 주소: ${cfg.baseUrl || '(없음)'}  토큰: ${cfg.token ? `있음(${cfg.token.length}자)` : '없음'}`);
    console.log(`Claude: ${bin ?? '(찾지 못함 — CLAUDE_BIN 으로 지정)'}`);
    if (bin) console.log(`Claude 로그인: ${{ true: '됨', false: '안 됨 — npm run runner -- --login', null: '확인 못 함' }[await checkLogin(bin)]}`);
    return;
  }
  if (args.has('--login')) {
    if (!bin) throw new Error('Claude Code 실행 파일을 찾지 못했습니다. CLAUDE_BIN 환경 변수로 지정하세요.');
    spawnSync(bin, ['auth', 'login'], { stdio: 'inherit', env: claudeEnv(process.env) });
    const ok = await checkLogin(bin);
    console.log(ok === false ? '아직 로그인되지 않았습니다.' : '로그인했습니다. 켜져 있는 러너는 1분 안에 다시 일을 받습니다.');
    if (ok === false) process.exitCode = 1;
    return;
  }
  if (!cfg.baseUrl || !cfg.token) throw new Error(`랭 주소·토큰이 없습니다. ${CONFIG} 를 만드세요(--setup 참고).`);
  if (!bin) throw new Error('Claude Code 실행 파일을 찾지 못했습니다. CLAUDE_BIN 환경 변수로 지정하세요.');
  takeLock();
  log(`러너 시작 · ${cfg.baseUrl} · Claude ${bin.split(/[\\/]/).slice(-3, -1).join('/')}`);
  let backoff = POLL_MS;
  let denied = 0;
  let busy = 0;
  // 로그인: 만료를 알면 일을 받지 않는다(받아서 실패하면 사용자가 그만큼 더 기다린다)
  let ready = true;
  let nextCheck = 0;
  const setReady = (v) => {
    if (v !== ready) log(v ? 'Claude 로그인 확인됨. 다시 일을 받습니다' : 'Claude 로그인이 만료됨. 새 터미널에서 npm run runner -- --login');
    ready = v;
    nextCheck = Date.now() + (v ? LOGIN_CHECK_MS : LOGIN_RETRY_MS);
  };
  const MAX_PARALLEL = 2; // 오래 걸리는 조사 뒤에 짧은 질문이 줄 서지 않게 두 개까지 함께
  const work = async (job) => {
    busy++;
    try {
      log(`작업 ${job.id} 시작(${job.mode})`);
      const exe = findClaude() ?? bin; // 앱 업데이트로 폴더가 바뀔 수 있다
      const result = await runClaude(exe, job);
      if (!result.ok && isLoginError(result.error)) {
        setReady(false);
        nextCheck = Date.now() + 5 * LOGIN_RETRY_MS; // 상태만 "로그인됨"으로 보이는 경우 바로 되풀이하지 않게
      }
      await call(cfg, `/api/claude/runner/${job.id}/result`, result);
      log(`작업 ${job.id} ${result.ok ? '완료' : `실패: ${result.error}`}`);
    } catch (e) {
      log(`작업 ${job.id} 결과 전송 실패: ${e.message}`);
    } finally {
      busy--;
    }
  };
  for (;;) {
    if (busy >= MAX_PARALLEL) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    try {
      if (Date.now() >= nextCheck) setReady((await checkLogin(findClaude() ?? bin)) !== false);
      const r = await call(cfg, '/api/claude/runner/next', { ready, wait: args.has('--once') ? 0 : 20 });
      if (!ready) {
        if (args.has('--once')) return;
        await new Promise((x) => setTimeout(x, LOGIN_RETRY_MS));
        continue;
      }
      denied = 0;
      backoff = POLL_MS;
      const job = r?.data;
      if (job) {
        if (args.has('--once')) return work(job);
        void work(job);
        continue; // 바로 다음 일을 묻는다
      }
      if (args.has('--once')) {
        log('맡긴 일 없음');
        return;
      }
      await new Promise((r) => setTimeout(r, 1000)); // 롱 폴링이 빈손이면 1초 쉬고 다시
      continue;
    } catch (e) {
      if (e.code === 401) {
        denied++;
        log(`토큰이 거부됨(${denied}/3)`);
        if (denied >= 3) throw new Error('토큰이 3번 거부되어 멈춥니다. runner.json 의 토큰과 RANG_RUNNER_TOKEN 비밀을 확인하세요.', { cause: e });
      } else log(`연결 오류: ${e.message}`);
      backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
    }
    await new Promise((r) => setTimeout(r, backoff));
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

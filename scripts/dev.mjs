// 로컬 실행: wrangler dev(8787, Worker+D1) + vite(5173). `npm run dev:demo` 는 데모 데이터·외부 호출 없음·비밀번호 demo.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

const mode = process.argv[2] === 'demo' ? 'demo' : 'live';
const isWin = process.platform === 'win32';
const npx = isWin ? 'npx.cmd' : 'npx';
const run = (args) => spawnSync(npx, args, { stdio: 'inherit', shell: isWin });

mkdirSync('dist/client', { recursive: true }); // wrangler 는 assets 폴더가 있어야 뜬다
const varsFile = mode === 'demo' ? '.dev.vars.demo' : '.dev.vars';
if (!existsSync(varsFile)) {
  const key = Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64');
  writeFileSync(varsFile, ['# 로컬 개발용(자동 생성, Git에 커밋되지 않음)', `RANG_ENCRYPTION_KEY=${key}`, ''].join('\n'));
  console.info(`${varsFile} 파일을 만들었습니다.`);
}
run(['wrangler', 'd1', 'migrations', 'apply', mode === 'demo' ? 'rang-demo' : 'rang', '--local', ...(mode === 'demo' ? ['--env', 'demo'] : [])]);
if (mode === 'demo') run(['wrangler', 'd1', 'execute', 'rang-demo', '--local', '--env', 'demo', '--file', 'scripts/seed/demo.sql']);

const workerArgs = ['wrangler', 'dev', '--port', '8787', ...(mode === 'demo' ? ['--env', 'demo', '--env-file', varsFile] : []), '--var', 'PUBLIC_BASE_URL:http://localhost:5173', '--var', 'ALLOWED_ORIGINS:http://localhost:5173'];
const children = [spawn(npx, workerArgs, { stdio: 'inherit', shell: isWin }), spawn(npx, ['vite'], { stdio: 'inherit', shell: isWin })];
console.info(`\n▶ 랭 (${mode === 'demo' ? '데모 모드' : '운영 모드'}) → http://localhost:5173\n`);
const stop = () => children.forEach((c) => c.kill());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

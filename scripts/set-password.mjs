// 관리자 비밀번호를 입력받아 PBKDF2 해시로 바꾼 뒤 곧바로 `wrangler secret put ADMIN_PASSWORD_HASH` 로 등록한다.
// 평문·해시 모두 화면·파일에 남기지 않는다.  사용: npm run secret:password:put
import { webcrypto } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const ITERATIONS = 100_000;
// npx·셸을 거치지 않고 로컬 wrangler 를 node 로 직접 실행한다(PowerShell 실행 정책·셸 인자 문제 회피)
const WRANGLER = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const wrangler = (args, opts) => spawn(process.execPath, [WRANGLER, ...args], opts);

// 비밀번호를 묻기 전에 Cloudflare 로그인부터 확인한다
const who = spawnSync(process.execPath, [WRANGLER, 'whoami'], { encoding: 'utf8' });
if (who.status !== 0 || /not authenticated/i.test(`${who.stdout}${who.stderr}`)) {
  console.error('Cloudflare에 로그인되어 있지 않아요. 먼저 아래를 실행해 브라우저에서 로그인한 뒤 다시 시도하세요.');
  console.error('  node node_modules/wrangler/bin/wrangler.js login');
  process.exit(1);
}

async function hash(password) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const key = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await webcrypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256);
  return `pbkdf2-sha256$${ITERATIONS}$${Buffer.from(salt).toString('base64')}$${Buffer.from(bits).toString('base64')}`;
}

function ask(prompt) {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  rl._writeToOutput = (s) => {
    if (s.includes(prompt)) process.stderr.write(prompt);
  };
  return new Promise((resolve) =>
    rl.question(prompt, (a) => {
      rl.close();
      process.stderr.write('\n');
      resolve(a);
    }),
  );
}

const pw = await ask('관리자 비밀번호(10자 이상, 화면에 안 보임): ');
if (/[\u3131-\u318E\uAC00-\uD7A3]/.test(pw)) {
  console.error('한글이 입력됐어요. 한/영 키를 영문으로 바꾼 뒤 다시 실행하세요.');
  process.exit(1);
}
if (!pw || pw.length < 10) {
  // 내용은 보여 주지 않고 글자 수만 알려 준다
  console.error(`비밀번호는 10자 이상이어야 합니다(받은 글자 수: ${pw ? pw.length : 0}).`);
  process.exit(1);
}
const again = await ask('한 번 더: ');
if (again !== pw) {
  console.error('두 번 입력한 값이 다릅니다.');
  process.exit(1);
}

const value = await hash(pw);
const child = wrangler(['secret', 'put', 'ADMIN_PASSWORD_HASH', '--env', ''], { stdio: ['pipe', 'inherit', 'inherit'] });
child.stdin.end(value);
child.on('exit', (code) => process.exit(code ?? 1));

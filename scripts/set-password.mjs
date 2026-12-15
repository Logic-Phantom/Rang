// 관리자 비밀번호를 입력받아 PBKDF2 해시로 바꾼 뒤 곧바로 `wrangler secret put ADMIN_PASSWORD_HASH` 로 등록한다.
// 평문·해시 모두 화면·파일에 남기지 않는다.  사용: npm run secret:password:put
import { webcrypto } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const ITERATIONS = 100_000;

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
const child = spawn('npx', ['wrangler', 'secret', 'put', 'ADMIN_PASSWORD_HASH'], { stdio: ['pipe', 'inherit', 'inherit'], shell: true });
child.stdin.end(value);
child.on('exit', (code) => process.exit(code ?? 1));

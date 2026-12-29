// 모델 경로 평가를 켠다(사용자가 직접 돌릴 때만). Workers AI 무료 한도(하루 1만 뉴런)를 쓴다.
// 필요한 값: CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN(Workers AI 읽기). 값은 출력하지 않는다.
import { spawnSync } from 'node:child_process';

if (process.env.CI) {
  console.error('CI 에서는 모델 평가를 돌리지 않습니다.');
  process.exit(1);
}
const missing = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'].filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`환경 변수가 없습니다: ${missing.join(', ')}. docs/RANG_EVAL_GUIDE.md 를 보세요.`);
  process.exit(1);
}
const r = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'tests/eval/model.eval.test.ts', '--disable-console-intercept'], { stdio: 'inherit', env: { ...process.env, RANG_EVAL_MODEL: '1' } });
process.exit(r.status ?? 1);

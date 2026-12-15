// 웹 푸시 VAPID 키 쌍 생성. 공개키는 wrangler.jsonc vars.VAPID_PUBLIC_KEY, 개인키(JWK)는 `wrangler secret put VAPID_PRIVATE_KEY`.
import { webcrypto } from 'node:crypto';

const kp = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const raw = Buffer.from(await webcrypto.subtle.exportKey('raw', kp.publicKey));
const jwk = await webcrypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
process.stdout.write(`VAPID_PUBLIC_KEY=${b64u(raw)}\n`);
console.error('↓ 개인키(JWK). 화면에만 출력하고 파일로 저장하지 않는다. `npx wrangler secret put VAPID_PRIVATE_KEY` 에 붙여 넣기:');
process.stdout.write(JSON.stringify(jwk) + '\n');

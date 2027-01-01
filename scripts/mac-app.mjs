#!/usr/bin/env node
// 맥용 랭(D-94) 빌드·설치.
//   npm run mac:app                # dist/mac/Rang.app 만들기
//   npm run mac:app -- --install   # ~/Applications 에 넣고 켜기
//   npm run mac:app -- --uninstall # 끄고 지우기(로그인할 때 켜기는 메뉴에서 먼저 끈다)
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { build } from 'esbuild';

if (process.platform !== 'darwin') throw new Error('맥에서만 만들 수 있습니다.');
const root = join(import.meta.dirname, '..');
const app = join(root, 'dist', 'mac', 'Rang.app');
const target = join(homedir(), 'Applications', 'Rang.app');
const ID = 'com.logicphantom.rang.mac';
const quit = () => {
  try {
    execFileSync('/usr/bin/pkill', ['-f', join(target, 'Contents', 'MacOS', 'Rang')]);
  } catch {
    /* 켜져 있지 않음 */
  }
};

if (process.argv.includes('--uninstall')) {
  quit();
  rmSync(target, { recursive: true, force: true });
  console.log('맥용 랭을 지웠습니다.');
} else {
  rmSync(app, { recursive: true, force: true });
  const [bin, res] = ['MacOS', 'Resources'].map((d) => join(app, 'Contents', d));
  for (const d of [bin, res]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${ID}</string>
  <key>CFBundleName</key><string>랭</string>
  <key>CFBundleExecutable</key><string>Rang</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleDevelopmentRegion</key><string>ko</string>
  <key>LSMinimumSystemVersion</key><string>26.0</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>“랭아”라고 부르는 말을 듣습니다. 소리는 이 맥 밖으로 나가지 않습니다.</string>
</dict></plist>
`,
  );
  const node = (process.env.PATH ?? '').split(delimiter).map((d) => join(d, 'node')).find((p) => p.startsWith('/') && !p.includes('node_modules') && existsSync(p)) ?? process.execPath;
  writeFileSync(join(res, 'node-path'), node);
  await Promise.all([
    build({ entryPoints: [join(root, 'mac', 'main.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: join(res, 'brain.mjs'), alias: { '@shared': join(root, 'shared') }, logLevel: 'error' }),
    new Promise((ok) => ok(execFileSync('swiftc', ['-O', join(root, 'mac', 'Rang.swift'), '-o', join(bin, 'Rang')], { stdio: 'inherit' }))),
  ]);
  // 개발자 인증서가 있으면 그것으로 서명한다. 없이 서명하면 다시 만들 때마다 맥이 마이크 허용을 또 묻는다
  const cert = /[0-9A-F]{40}(?= "Apple Development)/.exec(execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }))?.[0] ?? '-';
  execFileSync('/usr/bin/codesign', ['--force', '--sign', cert, '--identifier', ID, app], { stdio: 'inherit' });
  console.log(`만들었습니다: ${app}`);
  if (process.argv.includes('--install')) {
    quit();
    mkdirSync(join(homedir(), 'Applications'), { recursive: true });
    rmSync(target, { recursive: true, force: true });
    cpSync(app, target, { recursive: true });
    // 막 끈 앱이 다 내려가기 전에 켜면 실패한다(-600)
    await new Promise((ok) => setTimeout(ok, 1500));
    execFileSync('/usr/bin/open', [target]);
    console.log('설치하고 켰습니다. 마이크를 물으면 허용하세요.');
  }
}

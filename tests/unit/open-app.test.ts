// "배민 앱 열어줘"(D-82). 문장 표는 위젯 앱의 Kotlin 시험(AppNamesTest)과 함께 쓴다
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { knownApp, linkFor, openAppLink, parseOpenApp, WIDGET_PACKAGE, WIDGET_SCHEME } from '../../shared/openApp';
import { parseIntent } from '../../worker/src/agent/parser';
import { uaSummary } from '../../worker/src/routes/pair';
import cases from '../fixtures/open-app.ko.json';

const NOW = new Date('2026-12-28T05:00:00Z');
const intent = (t: string) => {
  const p = parseIntent(t, NOW);
  return p.kind === 'tool' ? p.tool : p.kind;
};

describe('앱 열기 말 알아듣기', () => {
  it.each(cases)('$text', ({ text, name, explicit }) => {
    expect(parseOpenApp(text)).toEqual(name === null ? null : { name, explicit });
  });

  it('줄임말은 대표 이름으로 바꾼다', () => {
    expect(knownApp('배민')?.name).toBe('배달의민족');
    expect(knownApp('유투브')?.name).toBe('유튜브');
    expect(knownApp('없는앱')).toBeNull();
  });
});

describe('랭 서버의 판단', () => {
  it('앱 열기는 Claude 에게 묻지 않고 바로 답한다', () => {
    expect(parseIntent('배민 어플 열어줘', NOW)).toEqual({ kind: 'tool', tool: 'app_open', args: { name: '배달의민족' }, intent: 'app_open' });
    expect(intent('유튜브 켜줘')).toBe('app_open');
    expect(intent('스픽 앱 열어줘')).toBe('app_open');
  });

  it('랭 자신의 기능을 켜거나 돌리는 말은 그대로 둔다', () => {
    expect(intent('루틴 다시 켜줘')).toBe('routine_manage');
    expect(intent('칩플리 다시 실행해줘')).toBe('workflow_rerun');
    for (const t of ['설정 열어줘', '메모 열어줘', '집중 모드 켜줘', '불 켜줘']) expect(intent(t), t).not.toBe('app_open');
  });

  it('앱 안에서 결제·주문까지 해 달라는 말은 계속 막는다', () => {
    expect(intent('배민 앱 열어서 치킨 주문해줘')).toBe('blocked');
  });
});

describe('여는 링크', () => {
  const link = openAppLink('배달의민족');
  it('안드로이드는 위젯 앱으로, 다른 기기는 Play 스토어로', () => {
    expect(linkFor(link, 'Mozilla/5.0 (Linux; Android 16)')).toEqual({ href: link, newTab: false });
    expect(linkFor(link, 'Mozilla/5.0 (Windows NT 10.0)')).toEqual({ href: `https://play.google.com/store/search?q=${encodeURIComponent('배달의민족')}&c=apps`, newTab: true });
    expect(linkFor('https://claude.ai/new', 'Android')).toEqual({ href: 'https://claude.ai/new', newTab: true });
  });

  it('패키지 이름과 주소 틀이 위젯 앱과 같다', () => {
    expect(readFileSync('android/app/build.gradle', 'utf8')).toContain(`applicationId '${WIDGET_PACKAGE}'`);
    expect(readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8')).toContain(`android:scheme="${WIDGET_SCHEME}"`);
  });
});

it('기기 승인 화면에 "랭 위젯"으로 보인다', () => {
  expect(uaSummary('RangWidget/1.0 (Android 16)')).toBe('랭 위젯 · Android');
});

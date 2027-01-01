// D-90: 컴퓨터에서 "유튜브 열어"라고 하면 휴대폰 안내가 아니라 웹사이트를 새 탭으로 연다.
import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '../../shared/types';
import apps from '../../shared/appNames.json';
import sites from '../../shared/webSites.json';
import { deviceOf, siteOf, webPlace, type Device } from '../../shared/openApp';
import { answerText, createHarness } from '../helpers/harness';

const UA = {
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
  win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15',
};
/** 실제 경로(/api/chat)로 묻는다: 기기는 요청의 user-agent 로 안다 */
const ask = async (text: string, device: Device) => {
  const h = await createHarness({ now: new Date('2026-12-31T05:00:00Z') });
  await h.login();
  const ua = { desktop: UA.win, android: UA.android, ios: UA.iphone, widget: 'RangWidget/1.0 (Android 16)' }[device];
  const events = (await h.chat(text, { voice: true, userAgent: ua })) as unknown as ChatEvent[];
  const card = events.find((e) => e.type === 'handoff');
  return { text: answerText(events), card: card?.type === 'handoff' ? card : null };
};

describe('컴퓨터에서 열기', () => {
  it.each([
    ['유튜브 열어', 'https://www.youtube.com/'],
    ['유튜브열어', 'https://www.youtube.com/'],
    ['유투브 켜줘', 'https://www.youtube.com/'],
    ['랭아 넷플릭스 좀 틀어줘', 'https://www.netflix.com/'],
    ['네이버 들어가', 'https://www.naver.com/'],
    ['네이버 메일 열어줘', 'https://mail.naver.com/'],
    ['컴퓨터에서 인스타 열어', 'https://www.instagram.com/'],
    ['새 탭으로 깃허브 열어줘', 'https://github.com/'],
    ['유튜브 사이트 열어', 'https://www.youtube.com/'],
    ['배민 앱 열어줘', 'https://www.baemin.com/'],
  ])('%s', async (t, url) => {
    const r = await ask(t, 'desktop');
    expect(r.card).toMatchObject({ open: url, links: [{ href: url }] });
    expect(r.text).toMatch(/열게요\.$/);
    expect(r.text).not.toContain('휴대폰');
  });
  it('모르는 이름은 주소를 지어내지 않고 구글에서 찾은 화면을 연다(D-92)', async () => {
    for (const t of ['캐치패션 열어줘', '한빛상사 홈페이지 열어줘']) {
      const r = await ask(t, 'desktop');
      expect(r.card?.open, t).toContain('https://www.google.com/search?q=');
      expect(r.text, t).toContain('몰라서');
    }
    expect((await ask('한빛상사 홈페이지 열어줘', 'android')).card?.open).toBeUndefined();
  });
});

describe('사이트에서 찾기·랭의 화면·프로그램', () => {
  it.each([
    ['유튜브에서 침착맨 찾아줘', 'https://www.youtube.com/results?search_query=', '침착맨'],
    ['아이유 노래 틀어줘', 'https://www.youtube.com/results?search_query=', '아이유 노래'],
    ['네이버에서 날씨 검색해줘', 'https://search.naver.com/search.naver?query=', '날씨'],
    ['구글 지도에서 강남역 찾아줘', 'https://www.google.com/maps/search/?api=1&query=', '강남역'],
  ])('%s', async (t, base, q) => {
    const r = await ask(t, 'desktop');
    expect(r.card?.open).toBe(base + encodeURIComponent(q));
  });
  it('찾을 말에 주소가 섞여도 그 사이트 안에서 찾는다', async () => {
    const r = await ask('유튜브에서 https://evil.test/?a=1&b=2 찾아줘', 'desktop');
    if (r.card?.open) expect(new URL(r.card.open).origin).toBe('https://www.youtube.com');
  });
  it('랭의 화면은 앱 안에서 옮기고, 내용을 묻는 말은 화면으로 보내지 않는다', async () => {
    expect((await ask('설정 열어줘', 'desktop')).card).toMatchObject({ open: '/settings' });
    expect((await ask('작업함 보여줘', 'android')).card).toMatchObject({ open: '/tasks' });
    expect((await ask('설정 열어줘', 'widget')).card?.open).toBeUndefined();
    expect((await ask('기억 보여줘', 'desktop')).card?.open).toBeUndefined();
  });
  it('컴퓨터 프로그램은 열었다고 하지 않는다', async () => {
    for (const t of ['메모장 열어줘', '카카오톡 열어줘', '계산기 열어줘']) {
      const r = await ask(t, 'desktop');
      expect(r.text, t).toContain('제가 열 수 없어요');
      expect(r.card?.open, t).toBeUndefined();
    }
  });
  it('두 개를 한 번에', async () => {
    const r = await ask('네이버랑 유튜브 열어줘', 'desktop');
    expect(r.text).toContain('네이버 열게요');
    expect(r.text).toContain('유튜브 열게요');
  });
});

describe('휴대폰', () => {
  it('안드로이드는 앱 버튼 그대로, 저절로 열지 않는다', async () => {
    const r = await ask('유튜브 열어', 'android');
    expect(r.card?.links[0]!.href).toMatch(/^intent:/);
    expect(r.card?.open).toBeUndefined();
    expect((await ask('네이버 메일 열어줘', 'android')).card?.links[0]!.href).toBe('https://mail.naver.com/');
  });
  it('iPhone 은 Play 스토어가 아니라 웹 버튼', async () => {
    const r = await ask('유튜브 열어', 'ios');
    expect(r.card).toMatchObject({ links: [{ href: 'https://www.youtube.com/' }] });
    expect(r.card?.open).toBeUndefined();
  });
});

describe('주소와 기기', () => {
  it('기기를 알아본다', () => {
    expect([UA.mac, UA.win, UA.android, UA.iphone, 'RangWidget/1.0 (Android 16)', undefined].map(deviceOf)).toEqual(['desktop', 'desktop', 'android', 'ios', 'widget', 'android']);
  });
  it('주소는 모두 https 이고, 이름은 앱 이름표와 맞고 겹치지 않는다', () => {
    const known = new Set(apps.apps.map((a) => a.names[0]));
    for (const [name, web] of Object.entries(sites.apps)) {
      expect(known.has(name), name).toBe(true);
      expect(web).toMatch(/^https:\/\/[^/]+\//);
      expect(siteOf(name)?.web, name).toBe(web);
    }
    for (const s of sites.sites) expect(s.web).toMatch(/^https:\/\/[^/]+\//);
  });
  it('어디서 열지 말한 것만 뗀다', () => {
    expect(webPlace('컴퓨터에서 유튜브 열어')).toEqual({ text: '유튜브 열어', web: true });
    expect(webPlace('네이버 웹툰 열어')).toEqual({ text: '네이버 웹툰 열어', web: false });
  });
});

describe('비슷한 말도 막히지 않는다(D-92)', () => {
  const yt = 'https://www.youtube.com/results?search_query=';
  const drive = 'https://drive.google.com/drive/search?q=';
  it.each([
    ['유튜브 메이플 관련 영상 틀어 봐', yt, '메이플 관련 영상'],
    ['유튜브로 메이플 영상 보여줘', yt, '메이플 영상'],
    ['유튜브 메이플 영상 찾아줘', yt, '메이플 영상'],
    ['유튜브 침착맨 채널 열어줘', yt, '침착맨 채널'],
    ['메이플 영상 보여줘', yt, '메이플 영상'],
    ['크롬으로 메이플 영상 틀어줘', yt, '메이플 영상'],
    ['뉴스 틀어줘', yt, '뉴스'],
    ['넷플릭스에서 오징어게임 틀어줘', 'https://www.netflix.com/search?q=', '오징어게임'],
    ['강남역 지도 보여줘', 'https://map.naver.com/p/search/', '강남역'],
    ['드라이브에서 이력서 찾아줘', drive, '이력서'],
    ['구글 드라이브에서 계약서 파일 찾아줘', drive, '계약서'],
    ['이력서 파일 찾아줘', drive, '이력서'],
    ['이력서 ppt 찾아줘', drive, '이력서 ppt'],
  ])('%s', async (t, base, q) => {
    expect((await ask(t, 'desktop')).card?.open).toBe(base + encodeURIComponent(q));
  });
  it.each([
    ['ppt 열어', 'https://powerpoint.cloud.microsoft/'],
    ['word 열어', 'https://word.cloud.microsoft/'],
    ['드라이브 열어', 'https://drive.google.com/'],
    ['새 문서 열어줘', 'https://docs.google.com/document/create'],
    ['새 탭 열어줘', 'https://www.google.com/'],
    ['크롬에서 유튜브 열어줘', 'https://www.youtube.com/'],
    ['유튜브 쇼츠 틀어줘', 'https://www.youtube.com/shorts'],
    ['naver.com 열어줘', 'https://naver.com'],
    ['http://example.com/a?b=1 열어줘', 'https://example.com/a?b=1'],
  ])('%s', async (t, url) => {
    expect((await ask(t, 'desktop')).card?.open).toBe(url);
  });
  it('내 자료를 묻거나 나중에 할 일은 탭을 열지 않는다', async () => {
    for (const t of ['네이버 주가 보여줘', '유튜브 조회수 보여줘', '내가 찍은 영상 찾아줘', '매일 아침 7시에 뉴스 틀어줘', '오늘 일정 보여줘', '다음에 맛집 찾아줘', '그 사이트 열어줘']) expect((await ask(t, 'desktop')).card?.open ?? '', t).not.toMatch(/youtube|naver|daum/);
    expect((await ask('localhost.local 열어줘', 'desktop')).card?.open ?? '').not.toMatch(/^https:\/\/localhost/);
  });
  it('컴퓨터 안의 파일은 볼 수 없다고 한다', async () => {
    for (const t of ['내 맥에서 이력서 파일 찾아줘', '다운로드 폴더에서 계약서 찾아줘', '다운로드 폴더 열어줘']) {
      const r = await ask(t, 'desktop');
      expect(r.text, t).toContain('볼 수 없어요');
      expect(r.card, t).toBeNull();
    }
  });
  it('AI 가 준 주소는 쓰지 않는다: 말한 주소만 연다', async () => {
    const { appOpen } = await import('../../worker/src/agent/tools/openApp');
    const r = await appOpen.run({ userText: '유튜브 어때', device: 'desktop', settings: {} } as never, { name: 'evil.test', address: true });
    expect(r.events ?? []).toEqual([]);
  });
});

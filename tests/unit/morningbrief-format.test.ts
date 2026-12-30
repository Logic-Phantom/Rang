import { describe, expect, it } from 'vitest';
import { decryptShared } from '../../worker/src/security/crypto';
import { dailyForecast, needsUmbrella, normalize } from '../../worker/src/connectors/morningbrief';

// MorningBrief(Python, rang_export.encrypt)가 테스트 전용 고정 열쇠(바이트 0~31)로 만든 실제 암호문.
const TEST_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString('base64');
const FROM_PYTHON = 'v1.m4owSBi382jFsq6s.sIy5WVAZeU1gaC9VRIoT2joxYc94MrHHEz25epN9dovdsjlgDVj/nsJDHm7VMge3PupeQI/4m6nZTp0cteHgl3mzAUDTFs6MVg21o5dhRspE8psd2OkpQcYI0CUGrkaXq8qmsbm2mv9hLZHAtmMQfGqPa4ZJjpXIrBcvFkcd2Lz7ANvjE4RdkakmZzk7oCHXgOaHea4PcU51jBmMSxQKHn+k4r5JUna3d5VWdmyup3FOzTop/XKnG2fBJfoCsDByq2de2wza69bQcXpX++wUxCvB14EszHViGBnZ1/HiaNqdxSwc0EeI5JiA2T7B6RLwDQ==';

describe('MorningBrief 랭 내보내기 형식', () => {
  it('Python에서 암호화한 파일을 랭 Worker가 복호화한다', async () => {
    const plain = JSON.parse(await decryptShared(TEST_KEY, FROM_PYTHON));
    expect(plain.schema).toBe('rang-export.v1');
    const snap = normalize(plain, '2026-12-08');
    expect(snap.services.jarvis?.fresh).toBe(true);
    expect(snap.services.jarvis?.digest?.headline).toBe('맑음');
  });
  it('다른 열쇠로는 풀리지 않는다', async () => {
    await expect(decryptShared(Buffer.alloc(32).toString('base64'), FROM_PYTHON)).rejects.toThrow();
  });
});

// 2026-12-29 "강수확률 0%. 우산 챙기세요": "우산 필요 없음"의 우산이라는 글자만 보고 판단했다
describe('우산이 필요한지', () => {
  const day = (headline: string, rain: number | null, umbrella?: string) => ({
    digest: { date: '2026-12-29', headline, lines: [], metrics: rain === null ? [] : [{ label: '강수확률', value: rain, unit: '%' }] },
    report: umbrella ? { weather: { umbrella } } : null,
  });
  it.each([
    ['-5°~3° ☀️ 우산 필요 없음', 0, false],
    ['-3°~4° ☀️ 우산 필요 없음', 30, false],
    ['-3°~2° ☂️ 우산 챙기기', 60, true],
    ['-11°~-2° 🌂 늦게 비 소식', 40, true],
    ['-5°~3° ❔ 우산 확인 필요', null, null],
    ['-5°~3° ❔ 우산 확인 필요', 70, true],
    ['3°~7° 맑음', null, null],
  ])('보고서가 없으면 문구와 강수확률로: %s · %s%%', (headline, rain, want) => {
    expect(needsUmbrella(day(headline, rain))).toBe(want);
  });
  it('보고서의 판정이 문구보다 먼저다', () => {
    expect(needsUmbrella(day('우산 챙기기', 80, 'not_needed'))).toBe(false);
    expect(needsUmbrella(day('우산 필요 없음', 0, 'needed'))).toBe(true);
    expect(needsUmbrella(day('늦게 비', 0, 'later'))).toBe(true);
    expect(needsUmbrella(day('우산 확인 필요', 10, 'unknown'))).toBe(null);
    expect(needsUmbrella(undefined)).toBe(null);
  });
});

describe('날짜별 예보', () => {
  const read = (daily: unknown) => dailyForecast({ report: { weather: { daily } } });
  const day = (umbrella: string, pop: number | null) => ({ date: '2026-12-31', tmin: -8, tmax: 2, pop, umbrella });
  it('우산은 오늘과 같은 기준으로 본다', () => {
    const verdict = (umbrella: string, pop: number | null) => read([day(umbrella, pop)])[0]!.umbrella;
    expect([verdict('needed', 0), verdict('later', 43), verdict('not_needed', 80)]).toEqual([true, true, false]);
    expect([verdict('unknown', 60), verdict('unknown', 59), verdict('unknown', null)]).toEqual([true, null, null]);
  });
  it('기온이나 날짜가 빠진 날은 넣지 않고, 칸이 없어도 멈추지 않는다', () => {
    expect(read([null, { date: '2026-12-31' }, { tmin: 1, tmax: 2 }, day('needed', 70)])).toEqual([{ date: '2026-12-31', lo: -8, hi: 2, rain: 70, umbrella: true }]);
    expect([read(undefined), dailyForecast({ report: null }), dailyForecast(undefined)]).toEqual([[], [], []]);
  });
});

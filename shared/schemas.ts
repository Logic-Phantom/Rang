// Worker 입력 검증 스키마(zod). 프런트 번들에는 들어가지 않는다.
import { z } from 'zod';
import { CHANGE_CATEGORIES, MEMORY_CATEGORIES, MEMORY_IMPORTANCE, MEMORY_KINDS, ROUTINE_ACTIONS, type SettingsDto } from './types';

export const memoryInput = z.object({
  kind: z.enum(MEMORY_KINDS),
  text: z.string().trim().min(1).max(300),
  pinned: z.boolean().optional(),
  // 기억 2.0(선택): 없으면 서버가 kind·문장에서 기본값을 정한다
  category: z.enum(MEMORY_CATEGORIES).optional(),
  importance: z.enum(MEMORY_IMPORTANCE).optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  /** 충돌 확인 카드에서 "기존 기억을 이 내용으로 바꾸기"를 고르면 그 기억 id */
  replaceId: z.string().max(40).optional(),
});

export const chatInput = z.object({
  text: z.string().trim().min(1).max(1000),
  /** 음성으로 들어온 요청인지(응답을 TTS로 읽을지 화면이 판단한다) */
  voice: z.boolean().optional(),
});

export const settingsInput = z.object({
  honorific: z.string().trim().max(20).optional(),
  speech: z.enum(['formal', 'casual']).optional(),
  wakeWord: z.boolean().optional(),
  tts: z.boolean().optional(),
  glyphSet: z.enum(['latin', 'hangul']).optional(),
  renderMode: z.enum(['ascii', 'dither', 'mixed']).optional(),
});

export type _SettingsCheck = Required<z.infer<typeof settingsInput>> extends SettingsDto ? true : never;

// ---------------- 랭 2.0 ----------------
export const notifyPrefsInput = z
  .object({
    categories: z.object(Object.fromEntries(CHANGE_CATEGORIES.map((c) => [c, z.boolean()])) as Record<(typeof CHANGE_CATEGORIES)[number], z.ZodBoolean>).partial(),
    quietEnabled: z.boolean(),
    quietStart: z.number().int().min(0).max(23),
    quietEnd: z.number().int().min(0).max(23),
    criticalAtNight: z.boolean(),
    marketThreshold: z.number().min(0.5).max(50),
    fixedcostThreshold: z.number().min(1).max(200),
    cheongyakKeywords: z.array(z.string().trim().min(1).max(20)).max(10),
  })
  .partial()
  .strict();

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const until = z.string().datetime().nullable().optional();
export const routineScheduleInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('daily'), time: hhmm, until }),
  z.object({ type: z.literal('weekdays'), time: hhmm, until }),
  z.object({ type: z.literal('weekends'), time: hhmm, until }),
  z.object({ type: z.literal('weekly'), days: z.array(z.number().int().min(0).max(6)).min(1).max(7), time: hhmm, until }),
  z.object({ type: z.literal('monthly_day'), day: z.number().int().min(1).max(31), time: hhmm, until }),
  z.object({ type: z.literal('monthly_nth'), nth: z.number().int().min(-1).max(5).refine((n) => n !== 0), weekday: z.number().int().min(0).max(6), time: hhmm, until }),
  // 무료 한도 보호: 최소 30분 간격
  z.object({ type: z.literal('interval'), minutes: z.number().int().min(30).max(60 * 24 * 31), anchor: z.string().datetime(), until }),
]);
export const routineInput = z
  .object({
    title: z.string().trim().min(1).max(60),
    action: z.enum(ROUTINE_ACTIONS),
    message: z.string().trim().max(120).nullable().optional(),
    schedule: routineScheduleInput,
  })
  .strict();
/** 작업함에서 Claude 에게 맡기기(D-66) */
export const claudeCapture = z.object({ prompt: z.string().trim().min(2).max(1500), how: z.enum(['quick', 'deep']) }).strict();
export const routinePatchInput = z
  .object({
    title: z.string().trim().min(1).max(60),
    message: z.string().trim().max(120).nullable(),
    schedule: routineScheduleInput,
    paused: z.boolean(),
    skipNext: z.boolean(),
  })
  .partial()
  .strict();

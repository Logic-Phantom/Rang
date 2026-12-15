// Worker 입력 검증 스키마(zod). 프런트 번들에는 들어가지 않는다.
import { z } from 'zod';
import { MEMORY_KINDS, type SettingsDto } from './types';

export const memoryInput = z.object({
  kind: z.enum(MEMORY_KINDS),
  text: z.string().trim().min(1).max(300),
  pinned: z.boolean().optional(),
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

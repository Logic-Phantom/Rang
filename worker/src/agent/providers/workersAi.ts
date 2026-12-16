// Workers AI 공급자: 개인 데이터가 얽힌 계획·문장 생성. Cloudflare 안에서 처리된다.
// 모델마다 응답 형식이 달라(레거시 {response, tool_calls} / OpenAI 호환 {choices}) 둘 다 읽는다.
import type { Env } from '../../env';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  tool_call_id?: string;
}
export interface LlmTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface LlmResult {
  text: string;
  toolCalls: { id: string; name: string; arguments: Record<string, unknown> }[];
  /** neurons: 응답이 알려 준 실제 사용량(있을 때만) */
  usage: { input: number; output: number; neurons?: number };
  model: string;
}

/** 모델별 대략 단가(USD/백만 토큰, 2026-12-15 `wrangler ai models list` 기준). 출력 단가는 목록에 없을 때 입력의 4배로 가정(추정). */
const PRICE: Record<string, { in: number; out: number }> = {
  '@cf/zai-org/glm-4.7-flash': { in: 0.0605, out: 0.4 },
  '@cf/google/gemma-4-26b-a4b-it': { in: 0.1, out: 0.4 },
  '@cf/openai/gpt-oss-20b': { in: 0.2, out: 0.3 },
  '@cf/aisingapore/gemma-sea-lion-v4-27b-it': { in: 0.351, out: 0.555 },
  '@cf/mistralai/mistral-small-3.1-24b-instruct': { in: 0.351, out: 0.555 },
};
/** 1,000 뉴런 = 0.011 USD (Workers AI 요금표) */
export function estimateNeurons(model: string, usage: { input: number; output: number }): number {
  const p = PRICE[model] ?? { in: 0.3, out: 1.2 };
  const usd = (usage.input * p.in + usage.output * p.out) / 1_000_000;
  return Math.ceil((usd / 0.011) * 1000);
}

function parseArgs(a: unknown): Record<string, unknown> {
  if (a && typeof a === 'object') return a as Record<string, unknown>;
  if (typeof a === 'string') {
    try {
      return JSON.parse(a) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

export function readAiResponse(raw: unknown, model: string): LlmResult {
  const r = (raw ?? {}) as Record<string, unknown>;
  const usageRaw = (r.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number; neurons?: number };
  const usage = {
    input: usageRaw.prompt_tokens ?? 0,
    output: usageRaw.completion_tokens ?? 0,
    ...(typeof usageRaw.neurons === 'number' ? { neurons: usageRaw.neurons } : {}),
  };
  // OpenAI 호환
  const choice = (r.choices as { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name: string; arguments: unknown } }[] } }[] | undefined)?.[0];
  if (choice?.message) {
    return {
      text: choice.message.content ?? '',
      toolCalls: (choice.message.tool_calls ?? []).filter((t) => t.function?.name).map((t, i) => ({ id: t.id ?? `call_${i}`, name: t.function!.name, arguments: parseArgs(t.function!.arguments) })),
      usage,
      model,
    };
  }
  // 레거시
  const calls = (r.tool_calls as { name: string; arguments: unknown }[] | undefined) ?? [];
  return { text: typeof r.response === 'string' ? r.response : '', toolCalls: calls.map((t, i) => ({ id: `call_${i}`, name: t.name, arguments: parseArgs(t.arguments) })), usage, model };
}

/**
 * 도구 없이 글만 쓰는 일(요약)은 생각 단계가 없는 모델을 쓴다. 기본 두 모델(glm-4.7-flash·gemma-4)은 추론 모델이라
 * 600~2000 토큰을 생각에 쓰고 빈 답을 내거나 40초 넘게 걸렸다(운영 로그, 2026-12-16).
 */
export const WRITER_MODELS = (env: Env) => [env.AI_WRITER_MODEL ?? '@cf/aisingapore/gemma-sea-lion-v4-27b-it', '@cf/mistralai/mistral-small-3.1-24b-instruct'];

export async function workersAiChat(env: Env, messages: LlmMessage[], tools: LlmTool[] | null, opts: { models?: string[]; maxTokens?: number } = {}): Promise<LlmResult> {
  if (!env.AI) throw new Error('AI_BINDING_MISSING');
  const models = opts.models ?? [env.AI_MODEL ?? '@cf/zai-org/glm-4.7-flash', env.AI_FALLBACK_MODEL ?? '@cf/google/gemma-4-26b-a4b-it'];
  let lastErr: unknown = null;
  for (const model of models) {
    try {
      const input: Record<string, unknown> = { messages, max_tokens: opts.maxTokens ?? 600, temperature: 0.2 };
      if (tools?.length) input.tools = tools.map((t) => ({ type: 'function', function: t }));
      return readAiResponse(await env.AI.run(model, input), model);
    } catch (err) {
      lastErr = err; // 무료 플랜 403(5035) 등 → 대체 모델
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('WORKERS_AI_FAILED');
}

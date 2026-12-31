import type { Device } from '../../../../shared/openApp';
import type { z } from 'zod';
import type { ChatEvent, Risk, SettingsDto, SourceChip } from '../../../../shared/types';
import type { AppDeps, Env } from '../../env';
import type { Json } from '../vault';
import type { DialogItem } from '../../../../shared/dialog';

export interface ToolContext {
  env: Env;
  deps: AppDeps;
  settings: SettingsDto;
  userText: string;
  /** 승인 후 실행일 때 작업 id(멱등 키·실행 추적 연결용) */
  taskId?: string;
  /** 음성으로 들어온 요청인지(작업 출처 기록용) */
  voice?: boolean;
  /** R45-03: 로그인 세션 해시(연속 대화 상태 키). 없으면 이어 말하기를 쓰지 않는다 */
  session?: string | null;
  /** 말한 기기(D-90). 모르면 휴대폰으로 본다 */
  device?: Device;
}

export interface ToolOutput {
  /** 구조화된 결과(근거 검증·LLM 문장 생성에 쓴다). 민감 경로는 sensitive 로 표시한다 */
  facts: Json;
  sensitive: string[];
  /** 규칙 기반 답(LLM 없이도 이 문장으로 답한다) */
  text: string;
  sources: SourceChip[];
  events?: ChatEvent[];
  /** 데이터가 오늘 것이 아니거나 장애가 있으면 true → 얼굴 alert */
  alert?: boolean;
  /** R45-03: 사용자에게 보여 준 목록(안정 ID·순서). “두 번째 거”가 가리킨다 */
  list?: DialogItem[];
}

export interface ApprovalPlan {
  title: string;
  what: string;
  where: string;
  reversible: string;
  dueAt?: string | null;
  /** 승인 카드에 보여 준 값 그대로 실행하도록 확정한 인자(예: 해석한 일정 시각·대상 일정 id). 없으면 원래 인자 */
  resolvedArgs?: Record<string, unknown>;
  /** 승인 카드를 만들 수 없는 이유(대상이 없거나 여러 개, 연결 안 됨). 있으면 카드 대신 이 문장으로 답한다 */
  refuse?: string;
  /** refuse 로 답할 때 함께 보낼 카드·출처(예: 대신 할 수 있는 링크) */
  refuseEvents?: ChatEvent[];
  refuseSources?: SourceChip[];
  /** refuse 로 되물을 때 보여 준 후보(이어서 “두 번째 거 …”로 고를 수 있게) */
  refuseList?: DialogItem[];
  /** 무엇을 승인받는지 말로 할 문장. 없으면 "승인을 받고 진행할게요" */
  ask?: string;
  /** 승인 카드와 함께 보낼 카드(예: 기다리지 않고 바로 할 수 있는 링크) */
  events?: ChatEvent[];
}

export interface ToolDef<A = Record<string, unknown>> {
  name: string;
  /** 얼굴 판독값에 보일 짧은 이름 */
  label: string;
  /** LLM 함수 호출용 설명 */
  description: string;
  risk: Risk;
  /** 외부 실행 한도를 쓰는지(A1 승인 판단) */
  external: boolean;
  input: z.ZodType<A>;
  /** LLM 함수 호출 스키마(JSON Schema) */
  parameters: Record<string, unknown>;
  /** 승인 카드 문구. 승인이 필요한 도구만 */
  plan?: (ctx: ToolContext, args: A) => Promise<ApprovalPlan> | ApprovalPlan;
  /** 승인 없이 바로 쓸 수 있는 경로(A0·A1 등) 또는 승인 후 실행 */
  run: (ctx: ToolContext, args: A) => Promise<ToolOutput>;
}

/** 존댓말/반말 */
export const say = (ctx: Pick<ToolContext, 'settings'>, formal: string, casual: string) => (ctx.settings.speech === 'casual' ? casual : formal);

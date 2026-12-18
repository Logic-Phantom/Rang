import { logSafe } from './privacy/policy';
import { createApp } from './app';
import { Agenda as AgendaImpl, watchAgenda } from './agenda/Agenda';
import { defaultDeps, type Env } from './env';

const app = createApp(defaultDeps);

/** Durable Object 클래스(런타임이 state, env 로 생성한다) */
export class Agenda extends AgendaImpl {
  constructor(state: ConstructorParameters<typeof AgendaImpl>[0], env: Env) {
    super(state, env, defaultDeps);
  }
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContextLike) {
    return app.fetch(request, env, ctx as never);
  },
  /**
   * 랭 4.1 독립 감시. wrangler.jsonc 의 triggers.crons 가 비어 있으면 호출되지 않는다(무료 Cron 5개가 다 쓰임, D-50).
   * Cron 하나가 생기면 설정만 바꾸면 바로 동작한다. 알람과 같은 DO 안에서 돌아 중복 발송이 없다.
   */
  scheduled(_event: unknown, env: Env, ctx: ExecutionContextLike) {
    ctx.waitUntil(watchAgenda(env, defaultDeps, 'scheduled').catch((err) => console.error('scheduled_watch_failed', logSafe((err as Error)?.message ?? String(err)))));
  },
};

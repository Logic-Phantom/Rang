import { createApp } from './app';
import { Agenda as AgendaImpl } from './agenda/Agenda';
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
};

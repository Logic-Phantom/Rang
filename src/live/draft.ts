// 드래프트 레이어: 흑백 커서 에이전트가 화면 위를 오가며 요소의 테두리를 긋고, 글자를 채우고, 실행 중인 곳에 표시를 단다.
// 사이트가 "지금 그려지고 있다"는 느낌을 주되 장식 파티클이 되지 않게, 커서는 실제 일(첫 조립·데이터 갱신·도구 실행)이 있을 때만 움직인다.
// 움직임 줄이기 설정이면 커서 없이 결과만 바로 보인다.
const NS = 'http://www.w3.org/2000/svg';
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const AGENTS = 3;
const GLYPHS = '01#%&*+=-:./<>[]{}ABCDEFGHJKLMNPRSTUVWXYZ';

export type Box = { left: number; top: number; width: number; height: number };
type Target = Element | Box | (() => Box | null);

interface Agent {
  id: number;
  g: SVGGElement;
  x: number;
  y: number;
  busy: boolean;
  hideTimer: number;
}

interface Job {
  target: Target;
  label?: string;
  /** 테두리를 남겨 둘지(mark), 그리고 지울지(build·ping) */
  keep: boolean;
  duration: number;
  done?: () => void;
  key?: string;
}

const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function boxOf(t: Target): Box | null {
  if (typeof t === 'function') return t();
  if (t instanceof Element) {
    const r = t.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }
  return t;
}

class DraftLayer {
  private svg: SVGSVGElement | null = null;
  private agents: Agent[] = [];
  private queue: Job[] = [];
  private marks = new Map<string, { rect: SVGRectElement; text: SVGTextElement; target: Target; raf: number }>();

  private ensure() {
    if (this.svg || typeof document === 'undefined') return;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'draft-layer');
    svg.setAttribute('aria-hidden', 'true');
    document.body.appendChild(svg);
    this.svg = svg;
    for (let i = 0; i < AGENTS; i++) {
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'draft-agent');
      // 화살표 커서(흰 면, 검은 1px 테두리) + 모노 이름표
      g.innerHTML = `<path d="M0 0 L0 15 L4 11 L7 18 L9.5 17 L6.5 10 L12 10 Z" /><text x="14" y="22">R${i + 1}</text>`;
      g.style.opacity = '0';
      svg.appendChild(g);
      const a: Agent = { id: i, g, x: window.innerWidth * (0.3 + 0.2 * i), y: window.innerHeight + 40, busy: false, hideTimer: 0 };
      this.move(a, a.x, a.y, 0);
      this.agents.push(a);
    }
  }

  private move(a: Agent, x: number, y: number, ms: number) {
    a.x = x;
    a.y = y;
    a.g.style.transition = ms ? `transform ${ms}ms ${EASE}, opacity 160ms ${EASE}` : 'none';
    a.g.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** 요소를 처음 그린다: 커서가 가서 테두리를 한 바퀴 긋고, 요소가 드러난다(테두리는 사라짐) */
  build(el: Element, label?: string) {
    if (reduced()) {
      el.setAttribute('data-draft', 'drawn');
      return;
    }
    el.setAttribute('data-draft', 'pending');
    this.enqueue({ target: el, label, keep: false, duration: 520, done: () => el.setAttribute('data-draft', 'drawn') });
  }

  /** 데이터가 바뀐 곳을 짧게 다시 긋는다 */
  ping(target: Target, label?: string) {
    if (reduced()) return;
    this.enqueue({ target, label, keep: false, duration: 360 });
  }

  /** 실행 중 표시: 테두리와 이름표를 남겨 두고 커서 하나가 곁에 머문다. unmark(key)로 지운다 */
  mark(key: string, target: Target, label: string) {
    this.ensure();
    if (this.marks.has(key)) {
      const m = this.marks.get(key)!;
      m.text.textContent = label;
      m.target = target;
      return;
    }
    this.enqueue({ target, label, keep: true, duration: reduced() ? 0 : 440, key });
  }

  unmark(key: string) {
    const m = this.marks.get(key);
    if (!m) return;
    cancelAnimationFrame(m.raf);
    m.rect.remove();
    m.text.remove();
    this.marks.delete(key);
  }

  /** 글자를 무작위 글리프에서 실제 글자로 풀어 낸다(제목·판독값) */
  decode(el: HTMLElement, final = el.textContent ?? '', ms = 520) {
    if (reduced() || !final) {
      el.textContent = final;
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const u = Math.min(1, (now - start) / ms);
      const fixed = Math.floor(final.length * u);
      let out = final.slice(0, fixed);
      for (let i = fixed; i < final.length; i++) out += final[i] === ' ' ? ' ' : GLYPHS[(Math.random() * GLYPHS.length) | 0];
      el.textContent = out;
      if (u < 1) requestAnimationFrame(step);
      else el.textContent = final;
    };
    requestAnimationFrame(step);
  }

  private enqueue(job: Job) {
    this.ensure();
    this.queue.push(job);
    this.pump();
  }

  private pump() {
    for (const a of this.agents) {
      if (a.busy) continue;
      const job = this.queue.shift();
      if (!job) return;
      void this.run(a, job);
    }
  }

  private async run(a: Agent, job: Job) {
    const svg = this.svg!;
    a.busy = true;
    clearTimeout(a.hideTimer);
    const b = boxOf(job.target);
    if (!b) {
      job.done?.();
      a.busy = false;
      this.pump();
      return;
    }
    // 1) 커서가 왼쪽 위 모서리로 날아간다
    a.g.style.opacity = '1';
    const dist = Math.hypot(b.left - a.x, b.top - a.y);
    const travel = job.duration === 0 ? 0 : Math.min(520, 160 + dist * 0.35);
    this.move(a, b.left, b.top, travel);
    await wait(travel);

    // 2) 테두리를 한 바퀴 긋는다(커서가 모서리를 따라 돈다)
    const rect = document.createElementNS(NS, 'rect');
    rect.setAttribute('class', 'draft-box');
    setBox(rect, b);
    const per = 2 * (b.width + b.height);
    rect.style.strokeDasharray = `${per}`;
    rect.style.strokeDashoffset = `${per}`;
    svg.insertBefore(rect, svg.firstChild);
    let text: SVGTextElement | null = null;
    if (job.label) {
      text = document.createElementNS(NS, 'text');
      text.setAttribute('class', 'draft-label');
      text.setAttribute('x', String(b.left));
      text.setAttribute('y', String(Math.max(10, b.top - 6)));
      text.textContent = job.label;
      svg.insertBefore(text, svg.firstChild);
    }
    const d = job.duration;
    if (d > 0) {
      rect.getBoundingClientRect();
      rect.style.transition = `stroke-dashoffset ${d}ms linear`;
      rect.style.strokeDashoffset = '0';
      const legs: [number, number, number][] = [
        [b.left + b.width, b.top, b.width / per],
        [b.left + b.width, b.top + b.height, b.height / per],
        [b.left, b.top + b.height, b.width / per],
        [b.left, b.top, b.height / per],
      ];
      for (const [x, y, f] of legs) {
        const ms = d * f;
        a.g.style.transition = `transform ${ms}ms linear`;
        a.g.style.transform = `translate(${x}px, ${y}px)`;
        a.x = x;
        a.y = y;
        await wait(ms);
      }
    } else rect.style.strokeDashoffset = '0';
    job.done?.();

    if (job.keep && job.key) {
      // 표시는 남기고 대상이 움직이면 따라간다
      const follow = () => {
        const nb = boxOf(this.marks.get(job.key!)?.target ?? job.target);
        if (nb) {
          setBox(rect, nb);
          rect.style.strokeDasharray = 'none';
          if (text) {
            text.setAttribute('x', String(nb.left));
            text.setAttribute('y', String(Math.max(10, nb.top - 6)));
          }
        }
        const m = this.marks.get(job.key!);
        if (m) m.raf = requestAnimationFrame(follow);
      };
      this.marks.set(job.key, { rect, text: text ?? document.createElementNS(NS, 'text'), target: job.target, raf: requestAnimationFrame(follow) });
    } else {
      rect.style.transition = `opacity 320ms ${EASE}`;
      rect.style.opacity = '0';
      if (text) {
        text.style.transition = `opacity 320ms ${EASE}`;
        text.style.opacity = '0';
      }
      setTimeout(() => {
        rect.remove();
        text?.remove();
      }, 340);
    }

    a.busy = false;
    // 할 일이 없으면 잠시 뒤 사라진다
    a.hideTimer = window.setTimeout(() => {
      if (!a.busy) a.g.style.opacity = '0';
    }, 900);
    this.pump();
  }
}

function setBox(rect: SVGRectElement, b: Box) {
  rect.setAttribute('x', String(Math.round(b.left) + 0.5));
  rect.setAttribute('y', String(Math.round(b.top) + 0.5));
  rect.setAttribute('width', String(Math.max(0, Math.round(b.width) - 1)));
  rect.setAttribute('height', String(Math.max(0, Math.round(b.height) - 1)));
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const draft = new DraftLayer();

/**
 * R50-06: 화면 위 표시(src/live)에는 공개해도 되는 작업명만. 도구 라벨은 서버의 고정 문자열이지만,
 * 혹시 사용자 글·주소·숫자 식별자가 섞여 들어와도 지우고 짧게 자른다(확인된 건수·승인 상태는 호출하는 쪽이 붙인다).
 */
export function publicLabel(label: string): string {
  const clean = label
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '')
    .replace(/\d{4,}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (clean || '작업').slice(0, 24);
}

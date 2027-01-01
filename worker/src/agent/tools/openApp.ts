// 앱·사이트 열기(D-82, D-90). 안드로이드 폰에서는 앱을 여는 버튼을 주고, 컴퓨터에서는 웹사이트를 새 탭으로 연다.
// 홈 화면 위젯에서 말한 것은 여기까지 오지 않는다(폰 안에서 바로 연다). 위젯이 모르는 것(랭의 화면, 검색)만 버튼으로 준다.
import { z } from 'zod';
import { topicJosa } from '../../../../shared/life';
import { webPlace, isProgram, openAppLink, parseAddress, saysSite, SCREEN_NAMES, SCREEN_PATHS, searchUrl, siteOf, webSearch } from '../../../../shared/openApp';
import { getSources } from '../../knowledge/knowledge';
import { say, type ToolContext, type ToolDef, type ToolOutput } from './types';

const args = z.object({
  name: z.string().trim().min(1).max(30),
  web: z.boolean().optional(),
  /** 그 사이트에서 찾을 말("유튜브에서 아이유 노래 틀어줘") */
  query: z.string().trim().min(1).max(80).optional(),
  /** 말한 주소로 연다. 주소는 인자로 받지 않고 사용자의 말에서만 꺼낸다(AI 가 지어낼 수 없게) */
  address: z.boolean().optional(),
  /** 파일 찾기(D-92, D-93) */
  file: z.enum(['local', 'drive', 'any']).optional(),
  folder: z.enum(['Downloads', 'Documents', 'Desktop', 'Pictures']).optional(),
  fileKind: z.enum(['ppt', 'excel', 'word', 'pdf', 'hwp']).optional(),
  /** 설정에 적어 둔 내 주소 */
  mine: z.enum(['blog', 'portfolio', 'github']).optional(),
});

const card = (name: string, text: string, lead: string, link: { label: string; href: string }, open?: string): ToolOutput => ({
  facts: { app: name },
  sensitive: [],
  text,
  sources: [],
  events: [{ type: 'handoff', title: name, lead, links: [link], checklist: [], ...(open ? { open } : {}) }],
});
const only = (text: string): ToolOutput => ({ facts: { ok: false }, sensitive: [], text, sources: [] });

/** 주소를 안다: 컴퓨터는 새 탭으로 바로, 휴대폰은 버튼으로 */
function goTo(ctx: ToolContext, name: string, url: string, what: string): ToolOutput {
  const label = what === name ? `${name} 열기` : `${name}에서 보기`;
  if (ctx.device === 'desktop') return card(name, say(ctx, `${what} 열게요.`, `${what} 열게.`), say(ctx, '새 탭이 안 보이면 아래 버튼을 누르세요.', '새 탭이 안 보이면 아래 버튼을 눌러.'), { label, href: url }, url);
  return card(name, say(ctx, `아래 버튼을 누르면 ${what} 열려요.`, `아래 버튼을 누르면 ${what} 열려.`).replace(`${name} 열`, `${name} 사이트가 열`), new URL(url).hostname, { label, href: url });
}

function onWeb(ctx: ToolContext, name: string): ToolOutput {
  const s = siteOf(name);
  if (s) return goTo(ctx, s.name, s.web, s.name);
  if (ctx.device === 'desktop' && isProgram(name)) return only(say(ctx, `${name}${topicJosa(name)} 컴퓨터에 설치한 프로그램이라 제가 열 수 없어요. 웹사이트는 열 수 있어요.`, `${name}${topicJosa(name)} 컴퓨터에 설치한 프로그램이라 내가 못 열어. 웹사이트는 열 수 있어.`));
  // 주소를 지어내지 않고 검색 결과를 연다(D-92)
  if (ctx.device === 'desktop') {
    const url = webSearch(name);
    return card(name, say(ctx, `“${name}”${topicJosa(name)} 웹 주소를 몰라서 구글에서 찾은 화면을 열게요.`, `“${name}”${topicJosa(name)} 웹 주소를 몰라서 구글에서 찾은 화면을 열게.`), say(ctx, '새 탭이 안 보이면 아래 버튼을 누르세요.', '새 탭이 안 보이면 아래 버튼을 눌러.'), { label: `${name} 검색`, href: url }, url);
  }
  return card(
    name,
    say(ctx, `“${name}”${topicJosa(name)} 웹 주소를 몰라서 바로 열지 못했어요. 아래에서 찾아볼 수 있어요.`, `“${name}”${topicJosa(name)} 웹 주소를 몰라서 바로 못 열었어. 아래에서 찾아볼 수 있어.`),
    say(ctx, '컴퓨터에 설치한 프로그램은 열 수 없고, 웹사이트만 열어요.', '컴퓨터에 설치한 프로그램은 못 열고, 웹사이트만 열어.'),
    { label: `${name} 검색`, href: webSearch(name) },
  );
}

/** 파일 찾기. 맥 안은 서버가 볼 수 없다 → 랭을 연 브라우저가 맥의 도우미에 묻고, 결과는 서버로 오지 않는다(D-93) */
function findFile(ctx: ToolContext, a: z.infer<typeof args>): ToolOutput {
  const words = [a.query, a.fileKind && { ppt: 'ppt', excel: 'xlsx', word: 'docx', pdf: 'pdf', hwp: 'hwp' }[a.fileKind]].filter(Boolean).join(' ');
  const drive = a.query ? searchUrl('구글 드라이브', words)! : undefined;
  if (a.file === 'drive' || (a.file === 'any' && ctx.device !== 'desktop')) return goTo(ctx, '구글 드라이브', drive!, `구글 드라이브에서 “${a.query}” 찾은 화면`);
  if (ctx.device !== 'desktop') return only(say(ctx, '맥 안의 파일은 그 맥에서 랭을 열고 물어보셔야 찾을 수 있어요. 드라이브에 있으면 “드라이브에서 찾아줘”라고 해 주세요.', '맥 안의 파일은 그 맥에서 나를 열고 물어봐야 찾을 수 있어. 드라이브에 있으면 “드라이브에서 찾아줘”라고 해 줘.'));
  return {
    facts: { local: true },
    sensitive: [],
    text: a.query ? say(ctx, '맥에서 찾아볼게요.', '맥에서 찾아볼게.') : say(ctx, '폴더를 열게요.', '폴더를 열게.'),
    sources: [],
    events: [{ type: 'files', query: a.query ?? '', ...(a.folder ? { folder: a.folder } : {}), ...(a.fileKind ? { kind: a.fileKind } : {}), ...(a.file === 'any' ? { drive } : {}) }],
  };
}

const MINE = { blog: '블로그', portfolio: '포트폴리오', github: '깃허브' } as const;

export const appOpen: ToolDef<z.infer<typeof args>> = {
  name: 'app_open',
  label: '앱 열기',
  description: '사용자가 말한 앱이나 사이트를 연다(컴퓨터는 새 탭, 휴대폰은 여는 버튼). 그 안에서 무엇을 하지는 않는다',
  risk: 'A0',
  external: false,
  input: args,
  parameters: { type: 'object', properties: { name: { type: 'string', description: '앱·사이트 이름(예: 배달의민족)' }, query: { type: 'string', description: '그 사이트에서 찾을 말(있을 때만)' } }, required: ['name'] },
  async run(ctx, a) {
    if (a.mine) {
      const src = await getSources(ctx.env);
      const url = a.mine === 'github' ? src.github[0] && `https://github.com/${src.github[0]}` : src[a.mine][0];
      if (!url) return { ...only(say(ctx, `${MINE[a.mine]} 주소를 아직 몰라요. 설정 → 내 정보 출처에 적어 주시면 열 수 있어요.`, `${MINE[a.mine]} 주소를 아직 몰라. 설정 → 내 정보 출처에 적어 주면 열 수 있어.`)), sources: [{ label: '설정·내 정보 출처', href: '/settings' }] };
      return goTo(ctx, MINE[a.mine], url, MINE[a.mine]);
    }
    if (a.file && (a.query || a.folder)) return findFile(ctx, a);
    if (a.address) {
      const url = parseAddress(webPlace(ctx.userText).text);
      return url ? goTo(ctx, a.name, url, a.name) : only(say(ctx, '열 주소를 찾지 못했어요. 주소를 다시 말해 주세요.', '열 주소를 못 찾았어. 주소를 다시 말해 줘.'));
    }
    const found = a.query && siteOf(a.name) && searchUrl(siteOf(a.name)!.name, a.query);
    if (found) return goTo(ctx, siteOf(a.name)!.name, found, `${siteOf(a.name)!.name}에서 “${a.query}” 찾은 화면`);
    if (ctx.device === 'desktop' || ctx.device === 'ios' || ((a.web || siteOf(a.name)?.site) && siteOf(a.name))) return onWeb(ctx, a.name);
    if (a.web && saysSite(a.name)) return onWeb(ctx, a.name);
    return card(
      a.name,
      say(ctx, `아래 버튼을 누르면 휴대폰에서 “${a.name}” 앱이 열려요.`, `아래 버튼을 누르면 휴대폰에서 “${a.name}” 앱이 열려.`),
      say(ctx, '홈 화면의 랭 위젯에서는 말만 해도 바로 열려요.', '홈 화면의 랭 위젯에서는 말만 해도 바로 열려.'),
      { label: `${a.name} 열기`, href: openAppLink(a.name) },
    );
  },
};

const screenArgs = z.object({ name: z.enum(SCREEN_NAMES) });
/** 랭의 화면 옮기기: "설정 열어줘", "작업함 화면 보여줘" */
export const screenOpen: ToolDef<z.infer<typeof screenArgs>> = {
  name: 'screen_open',
  label: '화면 열기',
  description: '랭의 화면(설정·작업함·기억·생활·기록·오늘·운영)으로 옮긴다',
  risk: 'A0',
  external: false,
  input: screenArgs,
  parameters: { type: 'object', properties: { name: { type: 'string', enum: [...SCREEN_NAMES] } }, required: ['name'] },
  async run(ctx, a) {
    const path = SCREEN_PATHS[a.name];
    const link = { label: `${a.name} 열기`, href: path };
    if (ctx.device === 'widget') return card(a.name, say(ctx, `아래 버튼을 누르면 랭의 ${a.name} 화면이 열려요.`, `아래 버튼을 누르면 내 ${a.name} 화면이 열려.`), '', link);
    return card(a.name, say(ctx, `${a.name} 화면 열게요.`, `${a.name} 화면 열게.`), say(ctx, '화면이 안 바뀌면 아래 버튼을 누르세요.', '화면이 안 바뀌면 아래 버튼을 눌러.'), link, path);
  },
};

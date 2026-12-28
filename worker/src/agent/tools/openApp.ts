// 휴대폰 앱 열기(D-82). 웹 화면은 다른 앱을 스스로 열 수 없어 누를 버튼을 준다.
// 홈 화면 위젯에서 말한 것은 여기까지 오지 않는다(폰 안에서 바로 연다).
import { z } from 'zod';
import { openAppLink } from '../../../../shared/openApp';
import { say, type ToolDef } from './types';

const args = z.object({ name: z.string().trim().min(1).max(30) });

export const appOpen: ToolDef<z.infer<typeof args>> = {
  name: 'app_open',
  label: '앱 열기',
  description: '사용자 휴대폰에 설치된 앱을 여는 버튼을 준다. 앱 안에서 무엇을 하지는 않는다',
  risk: 'A0',
  external: false,
  input: args,
  parameters: { type: 'object', properties: { name: { type: 'string', description: '앱 이름(예: 배달의민족)' } }, required: ['name'] },
  async run(ctx, a) {
    return {
      facts: { app: a.name },
      sensitive: [],
      text: say(ctx, `아래 버튼을 누르면 휴대폰에서 “${a.name}” 앱이 열려요.`, `아래 버튼을 누르면 휴대폰에서 “${a.name}” 앱이 열려.`),
      sources: [],
      events: [
        {
          type: 'handoff',
          title: a.name,
          lead: say(ctx, '홈 화면의 랭 위젯에서는 말만 해도 바로 열려요.', '홈 화면의 랭 위젯에서는 말만 해도 바로 열려.'),
          links: [{ label: `${a.name} 열기`, href: openAppLink(a.name) }],
          checklist: [],
        },
      ],
    };
  },
};

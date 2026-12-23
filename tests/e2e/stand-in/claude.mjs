// 测试替身：顶替官方客户端，只对“跟导演对话”和“照参考片做几个版本”回固定答案，别的一律当作没登录。
import { readdirSync, readFileSync } from 'node:fs';

let asked = '';
const say = (value) => {
  const text = JSON.stringify(value);
  console.log(JSON.stringify({ type: 'stream_event', event: { delta: { text } } }));
  console.log(JSON.stringify({ type: 'result', result: text }));
  process.exit(0);
};
for await (const chunk of process.stdin) asked += chunk;
if (asked.includes('按上面 Hypit 的官方写法')) {
  const dir = new URL('../../fixtures/hypit/', import.meta.url);
  say({ files: readdirSync(dir).map((name) => ({ name, body: readFileSync(new URL(name, dir), 'utf-8') })) });
}
if (asked.includes('先吃透拆解里的结构和节奏')) {
  say({
    summary: '同一个咖啡师、同一句开场，换两种收尾。',
    alternatives: [
      { title: '这杯我请', change: '结尾请客', idea: '咖啡师先问凭什么卖四十，再把拿铁推到镜头前说这杯我请。' },
      { title: '八千公里', change: '结尾讲产地', idea: '咖啡师先问凭什么卖四十，再指着产地地图说豆子走了八千公里。' },
    ],
  });
}
if (!asked.includes('用户正在和你一起做片子')) {
  console.error('测试替身没有登录');
  process.exit(1);
}
const change = asked.includes('压到四秒');
const shot = (title, seconds) => ({ title, camera_plan: '慢推', description: `${title}，雾里传来橹声。`, prompt: `${title}，薄雾，低饱和`, references: [], seconds });
const answer = change
  ? { reply: '第三个镜头压到四秒，顺手把结尾那个重复的删掉。', proposals: [], changes: [{ do: 'change', shot: 3, title: '船头对望', seconds: 4, why: '信息够了就走，不拖' }, { do: 'delete', shot: 10, why: '和前一个意思重复' }] }
  : { reply: '两个方向，一个静一个动。', proposals: [shot('空渡口', 5), shot('船尾回头', 4)], changes: [] };
say(answer);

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
if (asked.includes('你按 n8n 的导出格式写出整个流程')) {
  const step = (name, type, typeVersion, x, parameters) => ({ id: name, name, type, typeVersion, position: [x, 300], parameters });
  const to = (node) => ({ main: [[{ node, type: 'main', index: 0 }]] });
  const nodes = [step('每周一早上', 'n8n-nodes-base.scheduleTrigger', 1.2, 0, { rule: { interval: [{ field: 'weeks', triggerAtDay: [1], triggerAtHour: 8 }] } }), step('做成片', 'CUSTOM.narralume', 1, 240, { does: 'film', label: '做成片', prompt: '一条咖啡小知识', ratio: '9:16', seconds: 30, wait: true })];
  // 头一回故意写成绕圈停不下来的，平台要拦住并让它改
  const connections = { 每周一早上: to('做成片'), ...(asked.includes('一直绕圈') ? {} : { 做成片: to('做成片') }) };
  say({ say: '每周一早上八点做一条三十秒的竖屏短片。', flow: { name: '每周一条', nodes, connections } });
}
if (asked.includes('判断这个镜头的「底层画面」')) {
  say({
    label_probs: { live_action: 0.9, ai_video: 0.1 },
    image_source: 'photo',
    evidence: ['手部动作自然'],
    generator_guess: 'unknown',
    description: '咖啡师把一杯拿铁推到镜头前，抬头看向镜头。',
    shot_size: '近景',
    camera_move: '推',
    style: '实拍，暖色柔光',
    aspects: {},
    performance: { who: '咖啡师', emotion: '得意', intensity: 'mid', face: '嘴角上扬，挑眉', body: '身体前倾', arc: [], voice: '', key: true },
    replication: { image_prompt: '近景，咖啡师站在吧台后', video_prompt: '镜头慢慢推近，咖啡师把杯子推过来', motion_prompt: '杯子向前滑动' },
  });
}
if (asked.includes('你是短视频拆解专家')) {
  say({ summary: '咖啡师请客的一条短片。', format: '剧情', hook: '开口就问凭什么卖四十', highlights: ['第 1 秒抛出反问，让人想听答案'], segments: [], characters: [{ id: 'A', name: '咖啡师', kind: 'person', look: '围裙，短发', role: '主角', voice: '', shots: [1] }], scenes: [], props: [], aspects: {}, overall_production: '实拍', warnings: [] });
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

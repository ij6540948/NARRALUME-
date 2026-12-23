// 测试替身：顶替官方客户端，只对“跟导演对话”回一份固定答案，别的一律当作没登录。
let asked = '';
for await (const chunk of process.stdin) asked += chunk;
if (!asked.includes('用户正在和你一起做片子')) {
  console.error('测试替身没有登录');
  process.exit(1);
}
const change = asked.includes('压到四秒');
const shot = (title, seconds) => ({ title, camera_plan: '慢推', description: `${title}，雾里传来橹声。`, prompt: `${title}，薄雾，低饱和`, references: [], seconds });
const answer = change
  ? { reply: '第三个镜头压到四秒，顺手把结尾那个重复的删掉。', proposals: [], changes: [{ do: 'change', shot: 3, title: '船头对望', seconds: 4, why: '信息够了就走，不拖' }, { do: 'delete', shot: 10, why: '和前一个意思重复' }] }
  : { reply: '两个方向，一个静一个动。', proposals: [shot('空渡口', 5), shot('船尾回头', 4)], changes: [] };
const text = JSON.stringify(answer);
console.log(JSON.stringify({ type: 'stream_event', event: { delta: { text } } }));
console.log(JSON.stringify({ type: 'result', result: text }));

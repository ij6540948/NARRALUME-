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
if (asked.includes('你是影视素材库的编目员')) say({ pictures: [{ number: 1, tags: ['码头', '清晨', '空镜'], unsure: ['江南'] }] });
if (asked.includes('你是剪辑师，正在用剪辑台剪片')) {
  // 只查剪辑台和主控接没接通：把整段素材原样放上去，不挑不裁。编号从剪辑台回的结果里取
  const found = (name) => asked.match(new RegExp(`"${name}\\\\+":\\s*\\\\+"([^"\\\\]+)`))?.[1]; // 结果是放在字符串里的，引号前带反斜杠；不带的是对话自己的编号
  const did = (name) => asked.includes(`"name": "${name}", "arguments": "`);
  const next = !did('list_media') ? ['list_media', {}] : !did('add_track') ? ['add_track', { trackType: 'video' }] : !did('add_clip') ? ['add_clip', { trackId: found('trackId'), mediaId: found('mediaId') ?? found('id'), startTime: 0 }] : null;
  say({ text: next ? '测试替身：做下一步' : '测试替身：素材已原样放上时间线', calls: next ? [{ name: next[0], arguments: next[1] }] : [] });
}
// 只查场记和对齐时长接没接通：固定的回答，写明是替身，不判断也不讲究长短
const given = () => JSON.parse(asked.match(/\{"(?:title|shots)":.*\}/)[0]);
if (asked.includes('你是场记，按《跨场连戏与连戏锁指南》')) {
  const { shots } = given();
  say({
    shots: shots.map((s) => ({ number: s.number, states: [...s.states, { who: '船夫', kind: '服装', now: '测试替身：灰蓑衣', since: 1, why: '一开始就是这样' }] })),
    locks: [{ name: '船夫', phrase: 'grey straw rain cape', shots: shots.map((s) => s.number) }],
    conflicts: [{ number: 2, what: '测试替身：蓑衣和第 1 个镜头对不上', prompt: `${shots[1].prompt}，船夫还穿着灰蓑衣` }],
  });
}
if (asked.includes('你是剪辑指导。这部片子要正好')) {
  const { shots } = given();
  const left = Number(asked.match(/这部片子要正好 (\d+) 格/)[1]) - shots.reduce((all, s) => all + s.frames, 0);
  const last = shots.findLast((s) => !s.locked).number;
  say({ say: '测试替身：差的都加在最后', shots: shots.map((s) => ({ number: s.number, frames: s.frames + (s.number === last ? left : 0), why: s.number === last ? '测试替身' : '' })) });
}
// 只查分章和写文案接没接通：章固定从第 1、第 3 个镜头开始，文案写明是替身
if (asked.includes('你是剪辑指导，把这部片子分成几章')) say({ chapters: [{ name: '测试替身：开头', first: 1 }, { name: '测试替身：后来', first: 3 }] });
if (asked.includes('用户要拿自己的素材混剪一条短视频')) say({ script: '测试替身：这是写好的文案。' });
// 只查配字幕的任务接没接通：每个编号回一句写明是替身的话，不翻译
if (asked.includes('把下面的台词稿译成')) say({ lines: [...asked.matchAll(/"(\d+)": "限 /g)].map((m) => ({ n: Number(m[1]), text: `Stand-in line ${m[1]}` })) });
if (asked.includes('照上面的方法把它写成专业的描述')) {
  const colder = asked.includes('更冷清一点');
  say({ text: colder ? '雨夜老街空无一人，低机位，一个撑黑伞的背影慢慢走远，冷蓝色路灯在积水里晃。' : '雨夜的老街，低机位中景，一个撑伞的背影沿湿亮的石板路往前走，暖黄路灯在积水里拉出倒影，雨丝斜着落下，镜头缓缓跟在身后。', why: colder ? '街上的人都拿掉了，灯光换成了冷蓝色。' : '你说的背影没动，补了灯光、地面反光和镜头怎么跟。' });
}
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
if (asked.includes('你是专门研究爆款的剧本医生')) {
  await new Promise((done) => setTimeout(done, 1500)); // 留一会儿，看得到正在写、能停
  say(JSON.parse(readFileSync(new URL('./study.json', import.meta.url), 'utf-8')));
}
if (asked.includes('用户想把几条参考片的长处融成一条新片')) {
  say({
    learn: [{ ref: 'A', trait: '先压后扬：先让人受气，再翻盘' }, { ref: 'B', trait: '用一件小东西串起整条片子' }],
    leave: [{ ref: 'A', what: '工牌这个道具' }],
    conflicts: [{ what: 'A 要快节奏翻盘，B 要慢慢铺', choose: '开头用 A 的快，中段用 B 的物件过渡' }],
  });
}
if (asked.includes('你来检查新稿和参考片像不像')) {
  const versions = [...new Set([...asked.matchAll(/"version": "([A-Z])"/g)].map((m) => m[1]))];
  const same = (item) => ({ item, level: '没撞', theirs: '', mine: '', why: '两边没有对得上的地方', fix: '' });
  const near = { item: '剧情', level: '太像了', theirs: '开头被主管当众骂', mine: '开头也是当众被骂', why: '起因和场合都一样', fix: '换成客人当面退单' };
  say({ versions: versions.map((version) => ({ version, findings: [version === 'A' ? near : same('剧情'), ...['镜头顺序', '台词', '素材', '音乐', '标识'].map(same)] })) });
}
if (asked.includes('你是没参与写稿的审稿人')) {
  const items = ['开头抓不抓人', '主角想要什么清不清楚', '情绪有没有一层层推上去', '转折和兑现', '新鲜，不像参考片', 'AI 拍得出来', '看完想不想转发或接着看'];
  const marks = (list) => items.map((item, i) => ({ item, score: list[i], why: '稿子里写到了，但还能再具体' }));
  say({
    pick: 'B',
    pick_why: '产地这条线有画面，也没人拍过',
    versions: [
      { version: 'A', scores: marks([4, 3, 2, 2, 3, 5, 3]), best: '推杯子到镜头前那一下', weakest: '请客来得没有理由', fix: '中间加一位赶时间的客人，先被价格劝退再被留下', close: '' },
      { version: 'B', scores: marks([4, 4, 3, 4, 4, 4, 4]), best: '地图上的八千公里', weakest: '中段只有讲解', fix: '让一袋豆子自己走完这条路', close: '' },
    ],
  });
}
if (asked.includes('照审稿意见改这一个版本')) {
  say({ title: '这杯我请', change: '先劝退再请客', idea: '咖啡师问凭什么卖四十。赶时间的客人看了价格转身要走，咖啡师把刚做好的拿铁推到他面前：先喝，不值不收钱。客人喝完站住了，把四十块压在杯底。', changed: '加了一位被价格劝退的客人，请客有了理由' });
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

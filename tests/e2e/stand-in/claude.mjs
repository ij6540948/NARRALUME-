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
if (asked.includes('你是连续剧总编剧')) {
  say({
    series_dna: {
      core_hook_formula: '每集前 3 秒抛出当众危机，中段以技艺实证撕开真相，集尾抛更高层幕后悬念',
      escalation_pattern: '单坊冤案 → 全府暗账 → 漕运总署暗流',
      pacing_profile: '90 秒双拍推进，每集一次公开反转加一次集尾强留钩',
      abstract_bones: ['开场 3 秒当众压迫钩子', '底牌前置制造观众信息差', '先兑现小高潮再抛新危机'],
      forbidden_skin: ['原参考片职场人名与会议室桥段', '原片旧合同道具与原台词'],
    },
    adapted_series_bible: {
      world_premise: '明代江南官船造船坊与海运漕粮暗战：三日内交不出抗风龙骨实样全坊担责，匠人须以实学破除权贵倾轧',
      series_engine: '每集围绕一件待验官船军工构件展开，主角团以技艺实证破解贪腐设局并层层牵出幕后主使',
      core_characters: [
        { name: '沈砚', role: '流放造船匠人', motivation: '洗清父辈沉船冤案并保住船坊百户生计', flaw: '性情孤直不善官场周旋', arc: '隐忍求生到执掌官坊革新' },
        { name: '陆明远', role: '漕运监造官', motivation: '掩盖以次充好的官木亏空并攀附权贵', flaw: '迷信权势轻视匠作实学', arc: '步步紧逼反被铁证反噬' },
        { name: '苏清晏', role: '总督府女算学录事', motivation: '核清十年漕运假账复原家族清名', flaw: '初期只信账册不信人心', arc: '从冷眼旁观到与沈砚结成双线同盟' },
      ],
      relationship_web: [
        '沈砚与陆明远：明面监造与囚匠，暗地冤案见证人与真凶',
        '沈砚与苏清晏：技艺实证与账目暗线互为筹码，从互相试探到背靠背破局',
      ],
      originality_guardrails: [
        '严禁回流原参考片角色名、现代职场台词与旧合同道具',
        '每集反转必须由明代造船技艺或漕运账目因果自然推演',
      ],
      episode_cards: [
        { episode_number: 1, title: '验船惊变', goal: '阻止偷梁换柱的官船强行下水', hook: '试水大典斩缆瞬间主龙骨发出崩裂脆响', conflict: '陆明远当众将事故嫁祸给沈砚擅改图纸', turn: '沈砚当场劈开木芯露出暗记铜尺验明劣木', climax: '总督当众封船扣押监造副手', ending_hook: '劣木采买押印竟盖着总督府内印', handoff_state: '沈砚被钦点限期七日重造抗风龙骨' },
        { episode_number: 2, title: '暗账沉木', goal: '在木料断供前查清官木去向', hook: '深夜官仓突发大火烧毁全部入库红册', conflict: '船坊老匠被扣押，全坊面临停工问斩', turn: '苏清晏亮出按水纹密记的复式算筹底账', climax: '两人联手在码头截获私运金丝楠木货船', ending_hook: '船主交出一封未署名的京城火漆密令', handoff_state: '沈砚与苏清晏结盟并锁定京城幕后线' },
        { episode_number: 3, title: '怒海试锋', goal: '顶住飓风浪潮完成新船御前实测', hook: '试航前夜船舵销钉被人暗中换成脆铁', conflict: '陆明远带官兵围堵船坞强行提前起锚', turn: '沈砚早留双重榫卯暗锁并在风浪中反控航向', climax: '新船破浪归港，满场官民齐声喝彩', ending_hook: '总督宣布护航诏书背后藏着更大海禁暗局', handoff_state: '官坊洗冤重开，远洋主线全面展开' },
      ],
    },
  });
}
if (asked.includes('你是独立的反洗稿原创度审计员') || asked.includes('你来检查新稿和参考片像不像')) {
  const defaultItems = [
    '故事核与矛盾引擎',
    '人物关系拓扑',
    '核心事件与转折链',
    '镜头顺序与视听调度',
    '台词与金句表达',
    '专属道具与视觉符号',
    '音乐与声音标识',
    '人设名字与外皮换壳风险',
  ];
  const itemsMatch = asked.match(/完成全部 \d+ 项审查：([^。\n]+)/);
  const items = itemsMatch ? itemsMatch[1].split('、').map((x) => x.trim()).filter(Boolean) : defaultItems;
  let parsedVersions = [];
  const ctxLine = asked.split('\n').find((line) => line.startsWith('{"references":') && line.includes('"versions":'));
  if (ctxLine) {
    try {
      const parsed = JSON.parse(ctxLine);
      if (Array.isArray(parsed.versions)) parsedVersions = parsed.versions;
    } catch {
      parsedVersions = [];
    }
  }
  if (!parsedVersions.length) {
    const ids = [...new Set([...asked.matchAll(/"version":\s*"([A-Z])"/g)].map((m) => m[1]))];
    parsedVersions = ids.map((version) => ({ version, change: '', idea: '' }));
  }
  const buildFindings = (shallow) =>
    items.map((item) => {
      if (shallow && (item === '故事核与矛盾引擎' || item === '人设名字与外皮换壳风险')) {
        return {
          item,
          level: '太像了',
          theirs: '原片开头当众羞辱并用既有凭证翻盘',
          mine: '新稿仅换职业与商品表皮，仍沿用同构冲突与翻盘路径',
          why: '检测到浅层换名与换壳特征，故事引擎与参考片高度同构',
          fix: '彻底更换时代背景与赌注，重塑主角动机与对手双向筹码',
        };
      }
      if (item === '镜头顺序与视听调度') {
        return { item, level: '通用手法', theirs: '', mine: '', why: '仅借鉴行业通用快节奏开场结构，视听调度已重新设计', fix: '' };
      }
      return { item, level: '没撞', theirs: '', mine: '', why: '人物、台词、道具与核心事件均已独立原创重构', fix: '' };
    });
  say({
    versions: parsedVersions.map((v) => {
      const text = `${v.change ?? ''} ${v.idea ?? ''} ${v.blueprint ? JSON.stringify(v.blueprint) : ''}`;
      const rebuilt = text.includes('推倒重造') || text.includes('深度重构');
      const shallow = !rebuilt && text.includes('换皮测试');
      return {
        version: v.version,
        skin_swap_detected: shallow,
        skin_swap_evidence: shallow ? '检测到仅替换参考片外皮与表层人设，核心冲突引擎与转折链高度同构' : '',
        originality_verdict: shallow ? 'blocked_shallow_reskin' : 'pass',
        structural_distance_score: shallow ? 1 : rebuilt ? 5 : 4,
        rewrite_directives: shallow ? ['彻底重构时代世界观与核心赌注', '重塑主角与对手双向筹码及人物关系拓扑', '更换中段破局证据链与反转因果'] : [],
        findings: buildFindings(shallow),
      };
    }),
  });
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
if (asked.includes('照审稿意见')) {
  const deepRebuild = asked.includes('推倒重造') || asked.includes('防洗稿');
  if (deepRebuild) {
    say({
      title: '古窑试火',
      change: '推倒重造世界观与人物筹码',
      idea: '推倒重造深度重构：景德镇官窑开窑验收现场，年轻窑工沈砚面对督窑官以裂瓷嫁祸的死局，不再靠翻旧单据，而是当众引燃松枝试温验釉，借胎土窑变规律反证监造私换高岭土，用双线利益博弈逆转全坊命运。',
      changed: '已按防洗稿诊断彻底推倒重造时代背景、人物双向筹码与反转因果',
      blueprint: {
        world_and_stakes: '明代景德镇官窑开窑验收，交不出无裂青花官瓷全窑工匠都要顶罪入狱',
        story_core: '年轻窑工沈砚当众点火验釉，凭窑变规律反杀私换高岭土的督窑官',
        characters_rebuilt: [
          { name: '沈砚', role: '官窑试火匠人', motivation: '保住全窑匠人性命并查清师父失踪真相', flaw: '执拗死守老窑规矩', opponent_leverage: '督窑官握着封窑停饷的官印', why_not_rename: '由现代服务业改为明代手工业生死赌注，动机与筹码彻底独立' },
          { name: '周督窑', role: '朝廷监造官', motivation: '借裂瓷嫁祸掩盖私吞御瓷原料款项', flaw: '不懂窑温胎土实学', opponent_leverage: '沈砚藏着真品残片与窑温账', why_not_rename: '与主角形成官权与实学的双向牵制' },
        ],
        relationship_topology: ['沈砚与周督窑：表面掌印官与小窑工，实为贪腐设局者与唯一识破原料真伪的实操者'],
        hook_and_reversals: { opening_hook: '开窑锤落瞬间整排御瓷齐齐崩裂，全场死寂', reversal: '沈砚投入松枝复烧残片，釉面显出劣土独有灰斑当场锁死真凶' },
        beat_mapping: [
          { role: '开场钩子', kept_bone: '3 秒视觉失控制造强压迫感', new_meat: '开窑瞬间御瓷连环裂响替代职场摔稿' },
          { role: '公开反转', kept_bone: '众目睽睽下凭硬证据逆转风向', new_meat: '现场松枝试火验出劣质胎土替代亮旧合同' },
        ],
        keep_vs_reinvent_diff: [
          { role: '世界观与赌注', kept_bone: '保留高压力公共裁决场域', new_meat: '彻底重造为明代官窑生死验收局' },
          { role: '反转因果链', kept_bone: '保留前埋伏笔后公开验真节拍', new_meat: '改用胎土窑变物理规律而非纸面单据' },
        ],
        dialogue_and_visual_voice: { voice: '冷峻凝练古风短句，零现代腔调', visual_motif: '炉火松烟、青花裂纹与试温釉片' },
      },
    });
  }
  say({
    title: '这杯我请',
    change: '先劝退再请客',
    idea: '咖啡师问凭什么卖四十。赶时间的客人看了价格转身要走，咖啡师把刚做好的拿铁推到他面前：先喝，不值不收钱。客人喝完站住了，把四十块压在杯底。',
    changed: '加了一位被价格劝退的客人，请客有了理由',
    blueprint: {
      world_and_stakes: '早高峰写字楼楼下独立咖啡馆，面对低价连锁围剿必须用一杯风味守住品质口碑',
      story_core: '手冲店主以免费先喝反赌四十元定价，用真实风味扭转赶时间白领的质疑',
      characters_rebuilt: [
        { name: '阿川', role: '独立咖啡师', motivation: '证明精品手冲值回票价', flaw: '不善推销只认豆子品质', opponent_leverage: '客人随时可以转身去隔壁低价连锁', why_not_rename: '完全独立的生活消费冲突，无原片职场压迫关系' },
      ],
      relationship_topology: ['阿川与赶时间客人：从价格怀疑到风味认同的双向试探'],
      hook_and_reversals: { opening_hook: '客人盯着四十元价目牌转身离开', reversal: '店主推杯请喝不值免单，客人一口停步压钱杯底' },
      beat_mapping: [{ role: '开场钩子', kept_bone: '前 3 秒抛出直白争议问题', new_meat: '价目牌劝退瞬间切入' }],
      keep_vs_reinvent_diff: [{ role: '核心冲突', kept_bone: '先抛质疑再给实证反转', new_meat: '改为味觉实测赢得自愿买单' }],
      dialogue_and_visual_voice: { voice: '日常利落口语，留白给动作', visual_motif: '升腾蒸汽与压在杯底的纸币' },
    },
  });
}
if (asked.includes('先吃透拆解里的')) {
  const reskinTest = asked.includes('换皮测试');
  say({
    summary: '同一个咖啡师、同一句开场，换两种收尾。',
    alternatives: [
      {
        title: '这杯我请',
        change: reskinTest ? '换皮测试：浅层换壳版' : '结尾请客',
        idea: reskinTest
          ? '换皮测试：咖啡师把原片退稿换成端错拿铁，照搬当众羞辱与旧凭证翻盘，先问凭什么卖四十，再把拿铁推到镜头前说这杯我请。'
          : '咖啡师先问凭什么卖四十，再把拿铁推到镜头前说这杯我请。',
        blueprint: {
          world_and_stakes: '早高峰街角独立精品咖啡吧，面对低价外卖冲击守住手冲品质底线',
          story_core: '固执咖啡师用先喝后付的反常举动当场回应四十元定价质疑',
          characters_rebuilt: [
            { name: '阿川', role: '手冲咖啡师', motivation: '用真实风味赢得顾客认可', flaw: '性格倔强不爱解释', opponent_leverage: '挑剔熟客当场质疑性价比', why_not_rename: '围绕消费信任重造人物关系与互动筹码' },
          ],
          relationship_topology: ['阿川与质疑顾客：从价格对立转向味觉共鸣'],
          hook_and_reversals: { opening_hook: '开口直问一杯咖啡凭什么卖四十', reversal: '不等争辩直接推杯请客用口感作答' },
          beat_mapping: [
            { role: '开场钩子', kept_bone: '3 秒抛出争议反问抓注意力', new_meat: '四十元定价冲突直接切入吧台近景' },
            { role: '兑现反转', kept_bone: '用动作而非辩解完成翻盘', new_meat: '推杯请客一镜定格反转态度' },
          ],
          keep_vs_reinvent_diff: [
            { role: '故事世界观', kept_bone: '保留高密度短剧情绪起伏', new_meat: '转为清晨街角咖啡吧消费博弈' },
            { role: '人物与道具', kept_bone: '保留单一聚焦核心道具', new_meat: '以手冲热拿铁取代原片职场文件' },
          ],
          dialogue_and_visual_voice: { voice: '松弛有底气的短句口语', visual_motif: '温润拉花与推杯滑动特写' },
        },
      },
      {
        title: '八千公里',
        change: '结尾讲产地',
        idea: '咖啡师先问凭什么卖四十，再指着产地地图说豆子走了八千公里。',
        blueprint: {
          world_and_stakes: '连接高海拔庄园与城市清晨吧台的跨洲风味寻源之旅',
          story_core: '借一袋生豆跨越八千公里的旅程把抽象定价具象成可感画面',
          characters_rebuilt: [
            { name: '林舟', role: '寻豆烘焙师', motivation: '让产地农人的手艺被城市喝见', flaw: '沉迷细节容易慢热', opponent_leverage: '快节奏通勤族只给三秒耐心', why_not_rename: '以跨洲寻源视觉叙事完全重构人物与舞台' },
          ],
          relationship_topology: ['林舟与通勤客人：借地图与豆袋拉近产地与都市距离'],
          hook_and_reversals: { opening_hook: '质疑声未落镜头秒切产地手绘航线图', reversal: '把价格争议转化为跨越八千公里的风味故事' },
          beat_mapping: [
            { role: '开场钩子', kept_bone: '开场抛出强悬念提问', new_meat: '反问四十元定价并甩出航线地图' },
            { role: '情绪升维', kept_bone: '中段信息差层层推进', new_meat: '生豆跨洲里程与烘焙火候交错兑现价值' },
          ],
          keep_vs_reinvent_diff: [
            { role: '叙事引擎', kept_bone: '保留先抑后扬价值反转结构', new_meat: '改为地理寻源与手艺见证双线推进' },
            { role: '视觉符号', kept_bone: '保留强记忆点核心符号', new_meat: '手绘八千公里航线图与烘焙豆袋' },
          ],
          dialogue_and_visual_voice: { voice: '克制沉稳带画面感的讲述口吻', visual_motif: '手绘航线地图与深烘豆特写' },
        },
      },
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

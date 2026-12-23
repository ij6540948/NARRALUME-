// n8n 里的“叙光”节点：把一步活交给主控排队，等做完把素材编号交给下一步。能做什么、用哪个模型，都向主控现问，不写在这里。
const api = () => process.env.NARRALUME_API || 'http://127.0.0.1:8000';

async function call(ctx, method, path, body) {
  return ctx.helpers.httpRequest({ method, url: api() + path, body, json: true, timeout: 120000 });
}

const show = (...does) => ({ displayOptions: { show: { does } } });
const words = (name, displayName, does, more = {}) => ({ name, displayName, type: 'string', default: '', ...show(...does), ...more });

class Narralume {
  constructor() {
    this.description = {
      displayName: '叙光',
      name: 'narralume',
      icon: 'fa:play',
      iconColor: 'blue',
      group: ['transform'],
      version: 1,
      subtitle: '={{$parameter["label"] || $parameter["does"]}}',
      description: '出图、出片、配音、配乐、自动成片，都用自己的显卡',
      defaults: { name: '叙光' },
      inputs: ['main'],
      outputs: ['main'],
      properties: [
        {
          name: 'does',
          displayName: '做什么',
          type: 'options',
          noDataExpression: true,
          default: 'make',
          options: [
            { name: '做一件素材', value: 'make', description: '图片、镜头、配音、音乐或音效' },
            { name: '把文件放进素材库', value: 'keep', description: '上一步读到的文件，存好以后就能当参考素材' },
            { name: '一句话做成片', value: 'film', description: '开一部新片子，从剧本做到成片' },
            { name: '接着做一部片子', value: 'run', description: '已有的项目，从没做完的地方接着做到成片' },
            { name: '查一部片子', value: 'look', description: '看它有几个镜头、做到哪了' },
          ],
        },
        { name: 'label', displayName: '这一步叫什么', type: 'string', default: '' },
        { name: 'project', displayName: '放进哪部片子', type: 'options', typeOptions: { loadOptionsMethod: 'projects' }, default: 'library', ...show('make', 'keep', 'run', 'look') },
        { name: 'model', displayName: '用哪个模型', type: 'options', typeOptions: { loadOptionsMethod: 'models' }, default: '', ...show('make') },
        words('prompt', '要什么', ['make', 'film'], { typeOptions: { rows: 4 }, required: true }),
        words('control', '声音怎么念', ['make'], { description: '只有配音用得到' }),
        words('assets', '参考素材', ['make'], { default: '={{ $json.asset_id || "" }}', description: '素材编号，几个就用逗号隔开。默认接上一步做出来的' }),
        words('ratio', '画幅', ['make', 'film'], { default: '16:9' }),
        { name: 'duration', displayName: '多少秒', type: 'number', default: 5, ...show('make') },
        words('title', '片名', ['film']),
        { name: 'seconds', displayName: '成片多少秒', type: 'number', default: 60, ...show('film') },
        words('once', '防重复编号', ['film'], { description: '同一个编号只做一次。别的软件来叫时，把它带来的编号填在这里' }),
        { name: 'wait', displayName: '等它做完再往下走', type: 'boolean', default: true, ...show('make', 'film', 'run') },
      ],
    };
    this.methods = {
      loadOptions: {
        async projects() {
          return (await call(this, 'GET', '/api/v1/flows/projects')).items;
        },
        async models() {
          return (await call(this, 'GET', '/api/v1/flows/models')).items;
        },
      },
    };
  }

  async execute() {
    const out = [];
    const items = this.getInputData();
    for (let i = 0; i < items.length; i++) {
      const get = (name) => this.getNodeParameter(name, i, '');
      try {
        out.push({ json: { ...items[i].json, ...(await one(this, get, i)) }, pairedItem: { item: i } });
      } catch (err) {
        if (!this.continueOnFail()) throw err;
        out.push({ json: { ...items[i].json, error: err.message }, pairedItem: { item: i } });
      }
    }
    return [out];
  }
}

async function one(ctx, get, i) {
  const does = get('does');
  if (does === 'look') return call(ctx, 'GET', `/api/v1/flows/projects/${get('project')}`);
  if (does === 'keep') {
    const file = ctx.helpers.assertBinaryData(i, 'data');
    const query = new URLSearchParams({ project_id: get('project'), name: file.fileName || '素材' });
    const saved = await ctx.helpers.httpRequest({ method: 'POST', url: `${api()}/api/v1/canvas/assets?${query}`, body: await ctx.helpers.getBinaryDataBuffer(i, 'data'), headers: { 'content-type': file.mimeType } });
    return { asset_id: (typeof saved === 'string' ? JSON.parse(saved) : saved).id, name: file.fileName };
  }
  // 同一步重来，不会把活重复下；循环里的每一圈各算各的
  const key = get('once') ? `given-${get('once')}` : `flow-${ctx.getExecutionId()}-${ctx.getNode().id}-${ctx.getWorkflowDataProxy(i).$runIndex}-${i}`;
  if (does === 'make') {
    const asset_ids = String(get('assets')).split(/[,，\s]+/).filter(Boolean);
    let job = await call(ctx, 'POST', '/api/v1/canvas/jobs', { project_id: get('project'), model: get('model'), prompt: get('prompt'), control: get('control'), ratio: get('ratio'), duration: Number(get('duration')) || null, asset_ids });
    while (get('wait') && !['succeeded', 'failed', 'cancelled'].includes(job.state)) job = await call(ctx, 'GET', `/api/v1/canvas/jobs/${job.id}/wait`);
    if (['failed', 'cancelled'].includes(job.state)) throw new Error(job.events?.at(-1)?.detail || '这一步没有做成');
    return { job_id: job.id, asset_id: job.outputs?.[0] ?? null, asset_ids: job.outputs ?? [] };
  }
  const started = await call(ctx, 'POST', '/api/v1/flows/films', { project_id: does === 'run' ? get('project') : '', title: get('title'), prompt: get('prompt'), aspect: get('ratio'), seconds: Number(get('seconds')) || 60, key });
  let film = started;
  while (get('wait') && !['SUCCEEDED', 'FAILED', 'CANCELED'].includes(film.state)) film = await call(ctx, 'GET', `/api/v1/flows/films/${started.run_id}/wait`);
  if (['FAILED', 'CANCELED'].includes(film.state)) throw new Error(film.saying || '这部片子没有做成');
  return film;
}

module.exports = { Narralume };

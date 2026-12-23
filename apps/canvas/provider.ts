// 画布的模型来源：把生成交给叙光主控排队，由局域网里自己的显卡做。模型清单由主控按平台登记的写进来。
type Config = { api: string; project: string };
type Job = { id: string; state: string; outputs: string[] | null; wait_reason: string | null; events: { detail?: string }[] };
type Context = ProviderContext<Record<string, unknown>>;

async function call<T>(ctx: Context, path: string, init?: RequestInit): Promise<T> {
  const response = await ctx.tool.fetch((ctx.config as Config).api + path, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  const body = await response.text();
  if (!response.ok) throw new Error(ctx.tool.errorMessage(body) || `主控没有接受这次请求（${response.status}）`);
  return JSON.parse(body) as T;
}

/** 参考图先进素材库，任务里只带编号。 */
async function upload(ctx: Context, input: MediaInput): Promise<string> {
  const bytes = input.type === 'binary' ? input.data : input.type === 'base64' ? Buffer.from(input.data.replace(/^data:[^;]+;base64,/, ''), 'base64') : await (await ctx.tool.fetch(input.url)).arrayBuffer();
  const mime = input.mimeType ?? 'image/png';
  const query = new URLSearchParams({ project_id: (ctx.config as Config).project, name: input.name ?? `参考.${mime.split('/')[1]}` });
  return (await call<{ id: string }>(ctx, `/api/v1/canvas/assets?${query}`, { method: 'POST', headers: { 'content-type': mime }, body: bytes as BodyInit })).id;
}

async function wait(ctx: Context, id: string): Promise<MediaAsset[]> {
  for (;;) {
    const job = await call<Job>(ctx, `/api/v1/canvas/jobs/${id}/wait`);
    if (job.state === 'succeeded') {
      return Promise.all(
        (job.outputs ?? []).map(async (asset) => {
          const response = await ctx.tool.fetch(`${(ctx.config as Config).api}/api/v1/assets/${asset}/content`);
          const mimeType = response.headers.get('content-type')!.split(';')[0]!;
          return { type: 'binary' as const, data: new Uint8Array(await response.arrayBuffer()), mimeType, mediaType: mimeType.split('/')[0] as MediaAsset['mediaType'] };
        }),
      );
    }
    if (job.state === 'failed' || job.state === 'cancelled') {
      throw Object.assign(new Error(job.events.at(-1)?.detail || (job.state === 'failed' ? '这次没有做成' : '已经取消')), { code: 'MEDIA_TASK_FAILED' });
    }
  }
}

async function submit(ctx: Context, request: { model: string; prompt?: string; ratio?: string; size?: string; duration?: number }, inputs: (MediaInput | undefined)[]): Promise<MediaAsset[]> {
  const asset_ids: string[] = [];
  for (const input of inputs) if (input) asset_ids.push(await upload(ctx, input));
  const { model, prompt, ratio, size, duration } = request;
  const job = await call<Job>(ctx, '/api/v1/canvas/jobs', { method: 'POST', body: JSON.stringify({ project_id: (ctx.config as Config).project, model, prompt, ratio, size, duration, asset_ids }) });
  await ctx.saveTaskData?.({ job: job.id });
  return wait(ctx, job.id);
}

export default {
  id: 'narralume',
  label: '__LABEL__',
  version: '1.0.0',
  rules: [
    { type: 'input', field: 'api', title: '主控地址', value: '' },
    { type: 'input', field: 'project', title: '当前项目', value: '' },
  ],
  models: ['__MODELS__'],
  async generateImage(request) {
    return submit(this, request, request.images ?? []);
  },
  async generateVideo(request) {
    return submit(this, { ...request, size: request.resolution }, [request.firstFrame, ...(request.images ?? []), request.lastFrame, ...(request.videos ?? [])]);
  },
  async generateAudio(request) {
    return submit(this, { model: request.model, prompt: request.text ?? request.prompt }, request.audios ?? []);
  },
  async getPrice() {
    return { price: '不收费', tips: '用你自己的显卡做', totalAmount: 0 };
  },
  async resumeTask(data) {
    return wait(this, String(data.job));
  },
} satisfies ProviderDefinition;

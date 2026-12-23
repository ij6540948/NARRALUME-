// Hypit 的接入点：把它要的镜头、图片和声音交给叙光主控排队，由自己的显卡做。哪种请求用哪个模型、字段怎么对，都在 config/hypit.json。
import { createHash } from 'node:crypto';
import { canonicalize, defineEndpoint, wakeAfter } from '@hypit/hypit/endpoint';
import { compileWireRequest, generationTypes, mappingSupportsRequest, sealGeneratedAudioSet, sealGeneratedImageSet, sealGeneratedVideoSet } from '@hypit/generation';

const RESULT = {
  image: { type: generationTypes.imageSet, seal: (a) => sealGeneratedImageSet({ images: a }) },
  video: { type: generationTypes.videoSet, seal: (a) => sealGeneratedVideoSet({ videos: a }) },
  audio: { type: generationTypes.audioSet, seal: (a) => sealGeneratedAudioSet({ audios: a }) },
};
const INPUTS = ['first', 'images', 'last', 'videos', 'audios'];

export function cards({ instance, pool, api, project, wires, concurrency }) {
  async function call(path, init) {
    const response = await fetch(api + path, init);
    if (!response.ok) throw new Error(`主控没有接受这次请求（${response.status}）：${(await response.text()).slice(0, 400)}`);
    return response;
  }

  const capability = ({ capability: at, result, ...wire }) => {
    const mapping = { ...wire, capability: at, result };
    return {
      capability: at,
      returns: RESULT[result].type,
      lifecycle: 'asynchronous',
      supports: (need) => (mappingSupportsRequest(mapping, need.constraints) ? { status: 'supported' } : { status: 'unsupported', reason: '自己的显卡还不会用这一项参数' }),
      endpoint: {
        async start(context) {
          const { model, input } = await compileWireRequest(mapping, context.need.constraints, async (artifact) => {
            const query = new URLSearchParams({ project_id: project, name: `参考.${artifact.mediaType.split('/')[1]}` });
            const sent = await call(`/api/v1/canvas/assets?${query}`, { method: 'POST', headers: { 'content-type': artifact.mediaType }, body: await context.resources.get(artifact.resource) });
            return (await sent.json()).id;
          });
          const asset_ids = INPUTS.flatMap((name) => input[name] ?? []);
          const rest = Object.fromEntries(Object.entries(input).filter(([name]) => !INPUTS.includes(name)));
          const body = { project_id: project, model, ...rest, asset_ids };
          // 要的东西一模一样，就是同一件活：几个版本共用的镜头只做一次
          const share_key = `hypit-${createHash('sha256').update(JSON.stringify(canonicalize({ model, ...rest, asset_ids }))).digest('hex')}`;
          const job = await (await call('/api/v1/canvas/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, share_key }) })).json();
          await context.checkpoint?.({ handle: { id: job.id }, receipt: { id: job.id } });
          return { ...wakeAfter({ id: job.id }, 3000), receipt: { id: job.id } };
        },
        async poll(context) {
          const { id } = context.handle;
          const job = await (await call(`/api/v1/jobs/${id}`)).json();
          if (job.state === 'succeeded') return { status: 'ready', handle: { id, outputs: job.outputs } };
          if (job.state === 'failed' || job.state === 'cancelled') {
            return { status: 'failed', receipt: { id }, failure: { code: 'NARRALUME_JOB', message: job.events.at(-1)?.detail || '这件活没有做成' } };
          }
          return wakeAfter({ id }, 3000, Date.now(), { phase: job.wait_reason || job.events.at(-1)?.detail || job.state });
        },
        async collect(context) {
          const made = [];
          for (const asset of context.handle.outputs) {
            const response = await call(`/api/v1/assets/${asset}/content`);
            const mime = response.headers.get('content-type').split(';')[0];
            if (mime.startsWith(`${result}/`)) made.push(await context.resources.put(new Uint8Array(await response.arrayBuffer()), mime));
          }
          return { status: 'completed', result: { value: { kind: 'inline', value: canonicalize(RESULT[result].seal(made)) } } };
        },
      },
    };
  };
  return defineEndpoint({ instance, pool, defaultConcurrency: concurrency, capabilities: wires.map(capability) });
}

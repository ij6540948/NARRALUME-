// Single authoritative disk-backed Controller. No unsafe cross-tab last-write-wins.
import {readWorkspace as legacyRead,readBlob as legacyBlob} from './legacy-storage.js';
let revision=null, chain=Promise.resolve(), conflicted=false;
async function request(path,options={}){
  const response=await fetch('/api/v1'+path,options);
  if(!response.ok){let p={};try{p=await response.json()}catch{};const e=new Error(p.detail||'服务错误 '+response.status);e.status=response.status;throw e}
  return response;
}
export async function readWorkspace(){
  const data=await (await request('/workspace')).json();revision=data.revision;conflicted=false;
  if(data.state!==null)return data.state;
  // Migrate the previous IndexedDB only if the authoritative DB is empty.
  const old=await legacyRead().catch(()=>null);
  if(old?.projects?.length){
    for(const a of old.assets||[]){const b=await legacyBlob(a.id);if(!b)throw new Error('旧工程素材缺失: '+a.name);await writeBlob(a.id,b,a.name)}
    await writeWorkspace(old);return old;
  }
  return null;
}
export function currentRevision(){return revision}
export async function flushWrites(){await chain;if(conflicted)throw new Error('工程保存冲突，先导出备份再刷新。');return revision}
export function writeWorkspace(state){
 const snapshot=structuredClone(state);
 const work=chain.then(async()=>{
   if(revision===null||conflicted)throw new Error('工作区无法写入或发生冲突，请先保存备份再重新打开。');
   try{const r=await (await request('/workspace',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({expected_revision:revision,state:snapshot})})).json();revision=r.revision}
   catch(e){if(e.status===409){conflicted=true;try{localStorage.setItem('filmforge-conflict-draft',JSON.stringify(snapshot))}catch{}}throw e}
 });
 chain=work.catch(e=>{conflicted=true});return work;
}
export async function writeBlob(id,blob,name='素材'){
 const q=new URLSearchParams({kind:blob.type.split('/')[0],mime:blob.type,name});
 return (await request('/local-assets/'+encodeURIComponent(id)+'?'+q,{method:'PUT',body:blob})).json()
}
export async function readBlob(id){return (await request('/assets/'+encodeURIComponent(id)+'/content')).blob()}
export async function removeBlob(id){/* immutable stored objects remain for revisions */}
export async function getObjectURL(id){return URL.createObjectURL(await readBlob(id))}
export async function backupProject(p,assets){
 const ids=new Set([...p.shots.map(s=>s.assetId),p.musicId].filter(Boolean));const data=[];
 for(const a of assets.filter(a=>ids.has(a.id))){if(a.builtIn)continue;const blob=await readBlob(a.id);const buf=new Uint8Array(await blob.arrayBuffer());let binary='';for(let i=0;i<buf.length;i+=32768)binary+=String.fromCharCode(...buf.subarray(i,i+32768));data.push({meta:a,base64:btoa(binary)})}
 return {format:'filmforge.project',version:1,project:p,assets:data}
}
export async function restoreBackup(data){if(data?.format!=='filmforge.project'||data.version!==1||!Array.isArray(data.assets))throw new Error('不是支持的 FilmForge 项目备份');for(const a of data.assets){if(!a.meta?.id||typeof a.base64!=='string')throw new Error('无效备份素材');atob(a.base64)}return data}
export async function serverExport(project,width,height,fps,key){
 const expected_revision=await flushWrites();
 return (await request('/projects/'+encodeURIComponent(project.id)+'/exports',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expected_revision,width,height,fps,idempotency_key:key})})).json()
}
export async function getJob(id){return (await request('/jobs/'+encodeURIComponent(id))).json()}
export async function cancelJob(id){return (await request('/jobs/'+encodeURIComponent(id)+'/cancel',{method:'POST'})).json()}
export async function listJobs(){return (await request('/jobs')).json()}

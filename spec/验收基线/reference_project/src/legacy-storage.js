const DB = "filmforge-studio-v1",
  STORE = "workspace";
let promise;
function open() {
  if (!promise)
    promise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  return promise;
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode),
      s = t.objectStore(STORE);
    let req;
    try {
      req = fn(s);
    } catch (e) {
      reject(e);
      return;
    }
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("存储事务取消"));
  });
}
export const readWorkspace = () => tx("readonly", (s) => s.get("state"));
export const writeWorkspace = (state) =>
  tx("readwrite", (s) => s.put(state, "state"));
export const writeBlob = (id, blob) =>
  tx("readwrite", (s) => s.put(blob, "asset:" + id));
export const readBlob = (id) => tx("readonly", (s) => s.get("asset:" + id));
export const removeBlob = (id) =>
  tx("readwrite", (s) => s.delete("asset:" + id));
export async function getObjectURL(id) {
  let b = await readBlob(id);
  return b ? URL.createObjectURL(b) : null;
}
export async function backupProject(p, assets) {
  const ids = new Set(
    [...p.shots.map((s) => s.assetId), p.musicId].filter(Boolean),
  );
  const data = [];
  for (const a of assets.filter((a) => ids.has(a.id))) {
    if (a.builtIn) continue;
    const blob = await readBlob(a.id);
    if (!blob) throw new Error("缺少素材：" + a.name);
    const buf = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < buf.length; i += 32768)
      binary += String.fromCharCode(...buf.subarray(i, i + 32768));
    data.push({ meta: a, base64: btoa(binary) });
  }
  return { format: "filmforge.project", version: 1, project: p, assets: data };
}
export async function restoreBackup(data) {
  if (
    data?.format !== "filmforge.project" ||
    data.version !== 1 ||
    !Array.isArray(data.assets)
  )
    throw new Error("不是支持的 FilmForge 项目备份");
  return data;
}

import * as tus from 'tus-js-client';

import type { AssetRecord, TusCapabilities, UploadAssetOptions } from './types';

export const TUS_THRESHOLD_BYTES = 2 * 1024 * 1024;

export function parseTusOptions(res: Response): TusCapabilities {
  if (!res.ok) return { available: false, version: '', extensions: [], max_size: null };
  const version = res.headers.get('tus-version') || res.headers.get('tus-resumable') || '1.0.0';
  const extensions = (res.headers.get('tus-extension') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const maxRaw = res.headers.get('tus-max-size');
  return { available: true, version, extensions, max_size: maxRaw && Number.isFinite(Number(maxRaw)) ? Number(maxRaw) : null };
}

export function shouldUseTusUpload(file: File, opts?: UploadAssetOptions): boolean {
  return tus.isSupported && (opts?.resumable === true || (opts?.resumable !== false && file.size > TUS_THRESHOLD_BYTES));
}

export function runTusUpload(
  endpoint: string,
  file: File,
  sha256: string,
  projectId: string | undefined,
  opts: UploadAssetOptions | undefined,
  findByIdOrMeta: (assetId: string | null) => Promise<AssetRecord | null>,
): Promise<{ asset: AssetRecord } | { aborted: true }> {
  return new Promise((resolve, reject) => {
    let uploadId: string | null = null;
    let resolvedAsset: AssetRecord | null = null;
    let resolvedAssetId: string | null = null;

    const terminate = async () => {
      await upload.abort(false).catch(() => undefined);
      if (uploadId) {
        await fetch(`${endpoint}/${encodeURIComponent(uploadId)}`, {
          method: 'DELETE',
          headers: { 'Tus-Resumable': '1.0.0' },
        }).catch(() => undefined);
      }
      resolve({ aborted: true });
    };

    const upload = new tus.Upload(file, {
      endpoint,
      retryDelays: [0, 1000, 3000],
      chunkSize: opts?.chunkSize ?? 1024 * 1024,
      storeFingerprintForResuming: true,
      removeFingerprintOnSuccess: true,
      metadata: {
        filename: file.name,
        filetype: file.type || 'application/octet-stream',
        sha256,
        ...(opts?.rightsBasis ? { rights_basis: opts.rightsBasis } : {}),
        ...(projectId ? { project_id: projectId } : {}),
      },
      onUploadUrlAvailable: () => {
        if (upload.url) uploadId = upload.url.split('/').filter(Boolean).pop() ?? null;
        opts?.onTusStart?.({ uploadId, abort: (term = true) => (term ? terminate() : upload.abort(false).then(() => resolve({ aborted: true }))) });
      },
      onProgress: (bytesSent, bytesTotal) => {
        const percent = bytesTotal > 0 ? Math.min(100, Math.round((bytesSent / bytesTotal) * 100)) : 0;
        opts?.onProgress?.({ bytesSent, bytesTotal, percent, uploadId, viaTus: true });
      },
      onAfterResponse: (_req, res) => {
        const loc = res.getHeader('location');
        if (loc && !uploadId) uploadId = loc.split('/').filter(Boolean).pop() ?? null;
        const hdrId = res.getHeader('x-asset-id') || res.getHeader('x-narralume-asset-id');
        if (hdrId) resolvedAssetId = hdrId;
        const raw = res.getBody();
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw) as { asset?: AssetRecord; id?: string; asset_id?: string };
          if (parsed?.asset && typeof parsed.asset === 'object' && 'id' in parsed.asset) resolvedAsset = parsed.asset;
          else if (parsed?.id && 'original_name' in parsed) resolvedAsset = parsed as unknown as AssetRecord;
          else if (parsed?.asset_id || parsed?.id) resolvedAssetId = String(parsed.asset_id ?? parsed.id);
        } catch {
          // Standard tus 204 responses carry no response body.
        }
      },
      onSuccess: async () => {
        if (resolvedAsset) return resolve({ asset: resolvedAsset });
        const found = await findByIdOrMeta(resolvedAssetId).catch(() => null);
        if (found) return resolve({ asset: found });
        reject(new Error('tus upload finished without asset record'));
      },
      onError: (err) => reject(err),
    });

    opts?.onTusStart?.({ uploadId: null, abort: (term = true) => (term ? terminate() : upload.abort(false).then(() => resolve({ aborted: true }))) });
    upload.findPreviousUploads().then(
      (previous) => {
        if (previous.length > 0) upload.resumeFromPreviousUpload(previous[0]);
        upload.start();
      },
      () => upload.start(),
    );
  });
}

import { resolveDims } from "./model.js";
// Actual HTTP boundary for the controller contract. No fake success or fabricated engine metrics.
export function validateEndpoint(value) {
  const u = new URL(value);
  if (
    !["http:", "https:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw new Error("请输入本地服务地址（HTTP 或 HTTPS）");
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const privateHost =
    h === "localhost" ||
    h === "::1" ||
    h.endsWith(".local") ||
    h.endsWith(".lan") ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h);
  if (!privateHost) throw new Error("只允许本机或局域网服务地址。");
  return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/$/, ""));
}
export class ControllerClient {
  constructor(base, token = "") {
    this.base = validateEndpoint(base);
    this.token = token;
  }
  async request(
    path,
    { method = "GET", body, signal, binary = false, headers = {} } = {},
  ) {
    const controller = new AbortController();
    let timer = setTimeout(
      () => controller.abort(),
      method === "GET" ? 12000 : 45000,
    );
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      let res = await fetch(this.base + "/api/v1" + path, {
        method,
        headers: {
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(this.token ? { Authorization: "Bearer " + this.token } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (!res.ok) {
        let detail;
        try {
          detail = await res.json();
        } catch {}
        throw new Error(
          detail?.message || detail?.detail || "控制服务返回 " + res.status,
        );
      }
      return binary ? res.blob() : await res.json();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  health() {
    return this.request("/health");
  }
  cluster() {
    return this.request("/cluster");
  }
  capabilities() {
    return this.request("/capabilities");
  }
  createProject(p) {
    const [width, height] = resolveDims(p.ratio, 720);
    return this.request("/projects", {
      method: "POST",
      body: {
        title: p.title,
        settings: {
          width,
          height,
          fps: { num: 24, den: 1 },
          audio_sample_rate: 48000,
          locale: "zh-CN",
          color_config: { space: "rec709" },
        },
        schema_version: "1.0.0",
        idempotency_key: "ff-" + p.id,
      },
    });
  }
  submitJob(projectId, capability, params, key) {
    return this.request("/jobs", {
      method: "POST",
      body: {
        project_id: projectId,
        capability,
        params,
        asset_ids: [],
        model_selection: { quality: "quality" },
        budget: { retries: 1, max_outputs: 1 },
        schema_version: "1.0.0",
        idempotency_key: key,
      },
    });
  }
  job(id) {
    return this.request("/jobs/" + encodeURIComponent(id));
  }
  cancel(id) {
    return this.request("/jobs/" + encodeURIComponent(id) + "/cancel", {
      method: "POST",
      body: {
        reason: "用户取消",
        idempotency_key: "cancel-" + id,
        schema_version: "1.0.0",
      },
    });
  }
  content(id) {
    return this.request("/assets/" + encodeURIComponent(id) + "/content", {
      binary: true,
    });
  }
  createSession(pid, mode) {
    return this.request("/agent/sessions", {
      method: "POST",
      body: {
        project_id: pid,
        mode,
        idempotency_key: crypto.randomUUID(),
        schema_version: "1.0.0",
      },
    });
  }
  message(sid, text) {
    return this.request(
      "/agent/sessions/" + encodeURIComponent(sid) + "/messages",
      {
        method: "POST",
        body: {
          text,
          asset_ids: [],
          idempotency_key: crypto.randomUUID(),
          schema_version: "1.0.0",
        },
      },
    );
  }
  previewPlan(id, revision) {
    return this.request("/agent/plans/" + encodeURIComponent(id) + "/preview", {
      method: "POST",
      body: {
        expected_revision: revision,
        schema_version: "1.0.0",
        idempotency_key: crypto.randomUUID(),
      },
    });
  }
  applyPlan(id, revision, approval) {
    return this.request("/agent/plans/" + encodeURIComponent(id) + "/apply", {
      method: "POST",
      body: {
        expected_revision: revision,
        approval_id: approval,
        idempotency_key: crypto.randomUUID(),
        schema_version: "1.0.0",
      },
    });
  }
}

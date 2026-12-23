import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// 界面测试对着真主控跑：真接口、真数据库、真素材库、真调度
const root = fileURLToPath(new URL('../..', import.meta.url));
const data = (process.env.NARRALUME_E2E_DIR ??= mkdtempSync(path.join(tmpdir(), 'nrlm-e2e-')));
const python = path.join(root, 'services/controller/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const slash = (p: string) => p.replaceAll('\\', '/');

export default defineConfig({
  testDir: '../../tests/e2e',
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  // 真 Chrome 才带 H.264 解码，剪辑页要真放视频
  use: { channel: 'chrome', headless: true, baseURL: 'http://127.0.0.1:18102', trace: 'off', viewport: { width: 1600, height: 1000 } },
  webServer: [
    {
      command: `"${process.env.TEMPORAL_SERVER_EXE}" --config-file "${slash(path.join(root, 'config/temporal-server.yaml'))}" start --service history --service matching --service frontend --service internal-frontend --service worker`,
      port: 17233,
      env: { NARRALUME_PORT: '18102', TEMPORAL_DYNAMIC_FILE: slash(path.join(root, 'config/temporal-dynamic.yaml')), TEMPORAL_SQLITE_FILE: slash(path.join(data, 'temporal.db')) },
    },
    {
      command: `"${python}" -m uvicorn narralume_controller.main:app --port 18102`,
      cwd: path.join(root, 'services/controller'),
      url: 'http://127.0.0.1:18102/api/v1/health',
      timeout: 90_000,
      // 官方 AI 客户端换成测试替身，不碰任何人的订阅
      env: { PATH: path.join(root, 'tests/e2e/stand-in') + path.delimiter + process.env.PATH, PYTHONUTF8: '1', NARRALUME_DATA_DIR: path.join(data, 'data'), NARRALUME_STATIC_DIR: path.join(root, 'apps/web/dist') },
    },
  ],
});

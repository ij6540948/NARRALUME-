import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

// 界面测试对着真主控跑：真接口、真数据库、真素材库、真调度
const root = fileURLToPath(new URL('../..', import.meta.url));
const data = (process.env.NARRALUME_E2E_DIR ??= mkdtempSync(path.join(tmpdir(), 'nrlm-e2e-')));
const python = path.join(root, 'services/controller/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const entry = `"${python}" -m narralume_controller.desktop_entry --database`;
process.env.NARRALUME_DATABASE_DOWN = `${entry} down`;
const database = { NARRALUME_DATA_DIR: path.join(data, 'data'), NARRALUME_DATABASE_PORT: '17496', NARRALUME_DATABASE_KEY: path.join(data, 'postgres/key'), PYTHONUTF8: '1' };
Object.assign(process.env, database);
const slash = (p: string) => p.replaceAll('\\', '/');

export default defineConfig({
  globalTeardown: './playwright.teardown.ts',
  testDir: '../../tests/e2e',
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  // 真 Chrome 才带 H.264 解码，剪辑页要真放视频
  use: { channel: 'chrome', headless: true, baseURL: 'http://127.0.0.1:18102', trace: 'off', viewport: { width: 1600, height: 1000 } },
  webServer: [
    {
      command: `${entry} up && "${process.env.TEMPORAL_SERVER_EXE}" --config-file "${slash(path.join(root, 'config/temporal-server.yaml'))}" start --service history --service matching --service frontend --service internal-frontend --service worker`,
      port: 17233,
      timeout: 90_000,
      env: { NARRALUME_PORT: '18102', TEMPORAL_DYNAMIC_FILE: slash(path.join(root, 'config/temporal-dynamic.yaml')) },
    },
    {
      command: `"${python}" -m uvicorn narralume_controller.main:app --port 18102`,
      cwd: path.join(root, 'services/controller'),
      url: 'http://127.0.0.1:18102/api/v1/health',
      timeout: 90_000,
      // 官方 AI 客户端换成测试替身，不碰任何人的订阅
      env: { PATH: path.join(root, 'tests/e2e/stand-in') + path.delimiter + process.env.PATH, NARRALUME_STATIC_DIR: path.join(root, 'apps/web/dist') },
    },
  ],
});

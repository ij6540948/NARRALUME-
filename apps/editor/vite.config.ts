/** 剪辑器用 OpenReel 自带的完整界面，这里只指定入口、放到 /editor/ 下，其余沿用它自己的构建配置。 */
import path from 'node:path';
import { loadConfigFromFile, type UserConfig } from 'vite';

const root = path.resolve(import.meta.dirname);
const web = path.join(process.env.OPENREEL_DIR ?? path.resolve(root, '../../vendor/openreel-video'), 'apps/web');

export default async (env: { command: 'build' | 'serve'; mode: string }): Promise<UserConfig> => {
  const upstream = (await loadConfigFromFile(env, path.join(web, 'vite.config.ts')))!.config;
  return {
    ...upstream,
    root,
    base: '/editor/',
    publicDir: path.join(web, 'public'),
    css: { postcss: web },
    build: { ...upstream.build, outDir: path.resolve(root, '../web/dist/editor'), emptyOutDir: true },
  };
};

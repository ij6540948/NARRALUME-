import { execSync } from 'node:child_process';

/** 数据库是单独起的，界面检查完要自己停掉。 */
export default () => void execSync(process.env.NARRALUME_DATABASE_DOWN!, { stdio: 'inherit' });

import { execFileSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './lib.mjs';

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });
run(process.execPath, [join(ROOT, 'scripts', 'build.mjs')]);

const android = join(ROOT, 'android');
const web = join(android, 'app', 'src', 'main', 'assets', 'web');
rmSync(web, { recursive: true, force: true });
cpSync(join(ROOT, 'dist'), web, { recursive: true, filter: (src) => !src.endsWith('config.json') });

const win = process.platform === 'win32';
const args = [':app:assembleDebug', '-PlocalWeb'];
if (win) run(join(android, 'gradlew.bat'), args, { cwd: android, shell: true });
else run('sh', [join(android, 'gradlew'), ...args], { cwd: android });

import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { root } from './environment.mjs';

const envFile = join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const executable = join(root, 'src-tauri', 'target', 'release', process.platform === 'win32' ? 'betterchat.exe' : 'betterchat');
if (!existsSync(executable)) throw new Error('Build BetterChat first with npm run build:app.');
const child = spawn(executable, [], { cwd: root, env: process.env, detached: true, stdio: 'ignore' });
child.on('error', error => { console.error(`Could not start BetterChat: ${error.message}`); process.exitCode = 1; });
child.unref();

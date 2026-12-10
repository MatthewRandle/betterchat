import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { buildEnvironment, root } from './environment.mjs';
import { ensureTunnel } from './tunnel-client.mjs';

if (['check', 'test', 'build', 'clippy'].includes(process.argv[2])) await ensureTunnel();

const result = spawnSync('cargo', process.argv.slice(2), {
  cwd: join(root, 'src-tauri'),
  env: buildEnvironment(),
  stdio: 'inherit',
});
if (result.error) console.error(`Rust could not start: ${result.error.message}. See README.md for setup.`);
process.exit(result.status ?? 1);

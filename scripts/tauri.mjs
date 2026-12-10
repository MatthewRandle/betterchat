import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { buildEnvironment, releaseEnvironment, root } from './environment.mjs';
import { ensureTunnel } from './tunnel-client.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
let tunnel;
if (['dev', 'build'].includes(args[0])) {
  const flag = args.indexOf('--target');
  const target = flag >= 0 ? args[flag + 1] : args.find(arg => arg.startsWith('--target='))?.split('=')[1];
  tunnel = await ensureTunnel(target);
}

const require = createRequire(import.meta.url);
const cli = require.resolve('@tauri-apps/cli/tauri.js');
const environment = args[0] === 'build' && !args.includes('--debug') ? releaseEnvironment() : buildEnvironment();
const signingKey = join(root, '.updates/signing.key');
if (args[0] === 'build' && !environment.TAURI_SIGNING_PRIVATE_KEY && existsSync(signingKey)) {
  environment.TAURI_SIGNING_PRIVATE_KEY = signingKey;
  environment.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= '';
}
const result = spawnSync(process.execPath, [cli, ...args], {
  cwd: root,
  env: environment,
  stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);

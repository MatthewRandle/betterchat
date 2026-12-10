import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { root } from './environment.mjs';

const configFile = join(root, 'src-tauri/tauri.conf.json');
const config = JSON.parse(await readFile(configFile, 'utf8'));
const directory = join(root, '.updates');
const key = join(directory, 'signing.key');
const publicFile = `${key}.pub`;
if (!existsSync(key)) {
  if (config.plugins?.updater?.pubkey) throw new Error('This app already trusts a signing key. Restore .updates/signing.key from your backup; do not generate a replacement for existing installations.');
  await mkdir(directory, { recursive: true });
  const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
  // Capture CLI output: some signer versions print the private key. Never echo it.
  const result = spawnSync(process.execPath, [cli, 'signer', 'generate', '--ci', '--password', '', '--write-keys', key], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error('Could not generate the update signing key. No signer output was printed to protect key material.');
  await chmod(key, 0o600);
}
if (!existsSync(publicFile)) throw new Error('Restore the matching signing.key.pub file from your backup.');
const pubkey = (await readFile(publicFile, 'utf8')).trim();
if (config.plugins?.updater?.pubkey && config.plugins.updater.pubkey !== pubkey) throw new Error('The saved key does not match the app’s trusted public key. Restore the original key pair.');
config.bundle.createUpdaterArtifacts = true;
config.plugins ??= {};
config.plugins.updater = { pubkey, endpoints: ['https://github.com/MatthewRandle/betterchat/releases/latest/download/latest.json'], requireSignedVersion: true, windows: { installMode: 'passive' } };
await writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`);
console.log('Update signing is configured. The private key is git-ignored at .updates/signing.key.');
console.log('Back up that key, then add its contents to the GitHub Actions secret TAURI_SIGNING_PRIVATE_KEY.');
console.log('Repository secrets: https://github.com/MatthewRandle/betterchat/settings/secrets/actions');

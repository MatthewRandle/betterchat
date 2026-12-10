import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import * as tls from 'node:tls';
import sodium from 'libsodium-wrappers';
import { root } from './environment.mjs';

// Non-interactive: use existing GitHub Git credentials, never print or persist a token.
let token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
if (!token) {
  const git = process.platform === 'win32' && existsSync('C:/Program Files/Git/cmd/git.exe') ? 'C:/Program Files/Git/cmd/git.exe' : 'git';
  const result = spawnSync(git, ['-c', 'credential.interactive=never', 'credential', 'fill'], { input: 'protocol=https\nhost=github.com\npath=MatthewRandle/betterchat.git\n\n', encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }, windowsHide: true, timeout: 10000 });
  token = result.stdout?.split('\n').find(line => line.startsWith('password='))?.slice(9).trim();
}
if (!token) throw new Error('No cached GitHub publisher credentials. Add .updates/signing.key as TAURI_SIGNING_PRIVATE_KEY in repository Actions secrets manually.');
if (tls.setDefaultCACertificates && tls.getCACertificates) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);
const base = 'https://api.github.com/repos/MatthewRandle/betterchat/actions/secrets';
const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
const existing = await fetch(`${base}/TAURI_SIGNING_PRIVATE_KEY`, { headers, signal: AbortSignal.timeout(20000) });
if (existing.ok) { console.log('TAURI_SIGNING_PRIVATE_KEY already exists. It was not replaced; verify that it matches your backed-up publisher key.'); process.exit(0); }
if (existing.status !== 404) throw new Error(`Cannot inspect the signing secret (HTTP ${existing.status}). No secret changed.`);
const response = await fetch(`${base}/public-key`, { headers, signal: AbortSignal.timeout(20000) });
if (!response.ok) throw new Error(`Cannot read the repository encryption key (HTTP ${response.status}).`);
const publicKey = await response.json();
const config = JSON.parse(await readFile(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const keyFile = join(root, '.updates/signing.key');
if ((await readFile(`${keyFile}.pub`, 'utf8')).trim() !== config.plugins.updater.pubkey) throw new Error('Local publisher key does not match the app. No secret changed.');
await sodium.ready;
const plaintext = new Uint8Array(await readFile(keyFile));
const encrypted = sodium.crypto_box_seal(plaintext, sodium.from_base64(publicKey.key, sodium.base64_variants.ORIGINAL));
sodium.memzero(plaintext);
const result = await fetch(`${base}/TAURI_SIGNING_PRIVATE_KEY`, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ encrypted_value: sodium.to_base64(encrypted, sodium.base64_variants.ORIGINAL), key_id: publicKey.key_id }), signal: AbortSignal.timeout(20000) });
if (![201, 204].includes(result.status)) throw new Error(`Could not configure the signing secret (HTTP ${result.status}).`);
console.log('Configured repository Actions secret TAURI_SIGNING_PRIVATE_KEY using GitHub sealed-box encryption. No key or authentication token was printed.');

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { unzipSync } from 'fflate';
import * as tls from 'node:tls';
import { root } from './environment.mjs';

const manifest = JSON.parse(await readFile(join(root, 'third-party/tunnel-client/manifest.json'), 'utf8'));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
async function writeChanged(path, bytes) { try { if ((await readFile(path)).equals(Buffer.from(bytes))) return; } catch (error) { if (error.code !== 'ENOENT') throw error; } await writeFile(path, bytes); }
export const hostTarget = () => ({ win32: { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' }, darwin: { x64: 'x86_64-apple-darwin', arm64: 'aarch64-apple-darwin' }, linux: { x64: 'x86_64-unknown-linux-gnu', arm64: 'aarch64-unknown-linux-gnu' } }[process.platform]?.[process.arch]);

async function verified(asset, cache) {
  try { const bytes = await readFile(cache); if (sha256(bytes) === asset.sha256) return bytes; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (tls.setDefaultCACertificates && tls.getCACertificates) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Official tunnel-client download failed (${response.status}).`);
  if (Number(response.headers.get('content-length')) > 100_000_000) throw new Error('Tunnel archive exceeds the expected size.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== asset.sha256) throw new Error('Tunnel-client checksum mismatch; refusing to bundle it.');
  await mkdir(dirname(cache), { recursive: true }); await writeFile(cache, bytes);
  return bytes;
}

export async function ensureTunnel(target = hostTarget()) {
  const platform = manifest.platforms[target];
  if (!platform) throw new Error(`No pinned tunnel-client for ${target ?? 'this platform'}.`);
  const cache = join(root, '.tools/tunnel-client', manifest.version, target);
  const archive = await verified(platform.archive, join(cache, 'client.zip'));
  const filename = target.includes('windows') ? 'tunnel-client.exe' : 'tunnel-client';
  const entries = Object.entries(unzipSync(archive, { filter: file => file.name.split('/').at(-1) === filename }));
  if (entries.length !== 1 || !entries[0][1].length) throw new Error('Official archive must contain exactly one tunnel-client executable.');
  const output = join(root, 'src-tauri/binaries', `tunnel-client-${target}${target.includes('windows') ? '.exe' : ''}`);
  await mkdir(dirname(output), { recursive: true }); await writeChanged(output, entries[0][1]);
  if (!target.includes('windows')) await chmod(output, 0o755);
  const licenses = await verified(platform.licenses, join(cache, 'licenses.txt'));
  await writeChanged(join(root, 'third-party/tunnel-client/THIRD_PARTY_LICENSES.txt'), licenses);
  console.log(`Bundled official tunnel-client ${manifest.version} (${target}); SHA-256 verified.`);
  return { output, filename, target };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/tunnel-client.mjs')) await ensureTunnel(process.argv[2]);

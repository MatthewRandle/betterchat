import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { root } from './environment.mjs';

const read = async path => (await readFile(join(root, path), 'utf8')).replaceAll('\r\n', '\n');
const pkg = JSON.parse(await read('package.json'));
const config = JSON.parse(await read('src-tauri/tauri.conf.json'));
const cargo = await read('src-tauri/Cargo.toml');
const lock = JSON.parse(await read('package-lock.json'));
const cargoLock = await read('src-tauri/Cargo.lock');
const version = process.argv[2];
if (version === '--check') {
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('This release workflow publishes stable X.Y.Z versions only.');
  const nativeVersion = cargo.match(/\[package\][\s\S]*?\nversion = "([^"]+)"/)?.[1];
  const lockedVersion = cargoLock.match(/name = "betterchat"\nversion = "([^"]+)"/)?.[1];
  if (![config.version, nativeVersion, lockedVersion, lock.version, lock.packages[''].version].every(value => value === pkg.version)) throw new Error('App versions disagree. Run npm run release:version -- X.Y.Z.');
  if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== `v${pkg.version}`) throw new Error('Release tag must match the app version.');
  console.log(`Release versions match: ${pkg.version}`);
} else {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('Use a stable version, for example: npm run release:version -- 0.1.2');
  const parts = value => value.split('.').map(Number);
  const next = parts(version), current = parts(pkg.version);
  const firstDifference = next.findIndex((value, index) => value !== current[index]);
  if (firstDifference < 0 || next[firstDifference] < current[firstDifference]) throw new Error('Choose a version newer than the current release.');
  pkg.version = config.version = lock.version = lock.packages[''].version = version;
  const files = {
    'package.json': `${JSON.stringify(pkg, null, 2)}\n`, 'package-lock.json': `${JSON.stringify(lock, null, 2)}\n`,
    'src-tauri/tauri.conf.json': `${JSON.stringify(config, null, 2)}\n`,
    'src-tauri/Cargo.toml': cargo.replace(/(\[package\][\s\S]*?\nversion = ")[^"]+(".*)/, `$1${version}$2`),
    'src-tauri/Cargo.lock': cargoLock.replace(/(name = "betterchat"\nversion = ")[^"]+(".*)/, `$1${version}$2`),
  };
  for (const [path, contents] of Object.entries(files)) await writeFile(join(root, path), contents);
  console.log(`Prepared BetterChat ${version}. Commit the changes, then push the tag v${version} to publish.`);
}

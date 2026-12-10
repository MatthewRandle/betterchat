import { readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { root } from './environment.mjs';

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const directory = join(root, 'src-tauri/target/release/bundle/nsis');
const filename = `BetterChat_${pkg.version}_x64-setup.exe`;
const installer = join(directory, filename);
await access(installer);
const signature = (await readFile(`${installer}.sig`, 'utf8')).trim();
if (!signature) throw new Error('The release installer has no signature.');
if (process.argv[2] === 'verify') {
  const result = spawnSync(process.execPath, [join(root, 'scripts/cargo.mjs'), 'test', 'updates::tests::release_artifact_matches_trusted_publisher', '--', '--ignored'], { cwd: root, stdio: 'inherit', env: { ...process.env, BETTERCHAT_VERIFY_ARTIFACT: installer } });
  process.exit(result.status ?? 1);
} else if (process.argv[2] === 'manifest') {
  const platform = { url: `https://github.com/MatthewRandle/betterchat/releases/download/v${pkg.version}/${filename}`, signature };
  const manifest = { version: pkg.version, notes: `BetterChat ${pkg.version}. See the GitHub release for details.`, pub_date: new Date().toISOString(), platforms: { 'windows-x86_64': platform, 'windows-x86_64-nsis': platform } };
  await writeFile(join(directory, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Prepared latest.json for BetterChat ${pkg.version}.`);
} else throw new Error('Use verify or manifest.');

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const git = spawnSync('git', ['--version'], { windowsHide: true }).status === 0 ? 'git'
  : [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean).map(directory => join(directory, 'Git', 'cmd', 'git.exe')).find(existsSync);

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'betterchat publish ~'));
  const root = join(directory, 'checkout');
  const remote = join(directory, 'remote.git');
  await mkdir(join(root, 'scripts'), { recursive: true });
  await mkdir(join(root, 'src-tauri'));
  for (const script of ['publish-release.mjs', 'release-version.mjs']) {
    await writeFile(join(root, 'scripts', script), await readFile(new URL(`../scripts/${script}`, import.meta.url)));
  }
  await writeFile(join(root, 'scripts/environment.mjs'), 'import { fileURLToPath } from "node:url"; export const root = fileURLToPath(new URL("../", import.meta.url));');
  const files = {
    'package.json': '{"version":"0.1.4"}',
    'package-lock.json': '{"version":"0.1.4","packages":{"":{"version":"0.1.4"}}}',
    'src-tauri/tauri.conf.json': '{"version":"0.1.4"}',
    'src-tauri/Cargo.toml': '[package]\nname = "betterchat"\nversion = "0.1.4"\n',
    'src-tauri/Cargo.lock': '[[package]]\nname = "betterchat"\nversion = "0.1.4"\n',
    '.gitignore': 'secret.env\n',
  };
  for (const [path, contents] of Object.entries(files)) await writeFile(join(root, path), contents);
  const command = (...args) => {
    const result = spawnSync(git, args, { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  command('init', '--bare', remote);
  command('init', '-b', 'main');
  command('config', 'user.name', 'Release test');
  command('config', 'user.email', 'release@example.invalid');
  command('config', 'commit.gpgsign', 'false');
  command('config', 'tag.gpgsign', 'false');
  command('add', '.');
  command('commit', '-m', 'Initial');
  command('remote', 'add', 'origin', remote);
  command('push', 'origin', 'main');
  const publish = kind => spawnSync(process.execPath, ['scripts/publish-release.mjs', kind], {
    cwd: root, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GITHUB_REF_TYPE: '', GITHUB_REF_NAME: '' },
  });
  return { root, remote, command, publish, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

for (const [kind, version] of [['patch', '0.1.5'], ['minor', '0.2.0'], ['major', '1.0.0']]) {
  test(`one-command ${kind} release commits changes and pushes matching version and tag`, async () => {
    const f = await fixture();
    try {
      await writeFile(join(f.root, 'feature.txt'), 'new feature');
      await writeFile(join(f.root, 'secret.env'), 'ignored-secret');
      const result = f.publish(kind);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(await readFile(join(f.root, 'package.json'), 'utf8')).version, version);
      const head = f.command('rev-parse', 'HEAD');
      assert.equal(f.command('rev-parse', `v${version}`), head);
      assert.equal(f.command('--git-dir', f.remote, 'rev-parse', 'refs/heads/main'), head);
      assert.equal(f.command('--git-dir', f.remote, 'rev-parse', `refs/tags/v${version}`), head);
      assert.equal(f.command('--git-dir', f.remote, 'show', 'main:feature.txt'), 'new feature');
      assert.equal(f.command('ls-files', 'secret.env'), '');
      assert.equal(f.command('status', '--porcelain'), '');
    } finally { await f.cleanup(); }
  });
}

test('release preflight failures leave the version and working changes untouched', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'feature.txt'), 'pending change');
    f.command('checkout', '-b', 'feature');
    assert.match(f.publish('patch').stderr, /Switch to main/);
    f.command('checkout', 'main');
    f.command('tag', 'v0.1.5');
    assert.match(f.publish('patch').stderr, /already exists locally/);
    f.command('push', 'origin', 'v0.1.5');
    f.command('tag', '-d', 'v0.1.5');
    assert.match(f.publish('patch').stderr, /already on origin/);
    assert.equal(JSON.parse(await readFile(join(f.root, 'package.json'), 'utf8')).version, '0.1.4');
    assert.equal(f.command('status', '--porcelain'), '?? feature.txt');
  } finally { await f.cleanup(); }
});

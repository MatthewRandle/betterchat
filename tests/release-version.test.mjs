import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

for (const newline of ['\n', '\r\n']) {
  test(`release version validation and bump support ${newline === '\n' ? 'LF' : 'CRLF'} checkouts`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'betterchat version ~'));
    try {
      await mkdir(join(root, 'scripts'));
      await mkdir(join(root, 'src-tauri'));
      await writeFile(join(root, 'scripts/release-version.mjs'), await readFile(new URL('../scripts/release-version.mjs', import.meta.url)));
      await writeFile(join(root, 'scripts/environment.mjs'), 'import { fileURLToPath } from "node:url"; export const root = fileURLToPath(new URL("../", import.meta.url));');
      const files = {
        'package.json': '{"version":"0.1.1"}',
        'package-lock.json': '{"version":"0.1.1","packages":{"":{"version":"0.1.1"}}}',
        'src-tauri/tauri.conf.json': '{"version":"0.1.1"}',
        'src-tauri/Cargo.toml': '[package]\nname = "betterchat"\nversion = "0.1.1"\n',
        'src-tauri/Cargo.lock': '[[package]]\nname = "betterchat"\nversion = "0.1.1"\n',
      };
      for (const [file, content] of Object.entries(files)) await writeFile(join(root, file), content.replaceAll('\n', newline));
      const run = (argument, tag) => spawnSync(process.execPath, ['scripts/release-version.mjs', argument], { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: tag }, windowsHide: true });
      let result = run('--check', 'v0.1.1');
      assert.equal(result.status, 0, result.stderr);
      assert.notEqual(run('--check', 'v0.9.0').status, 0);
      result = run('0.1.2', 'v0.1.1');
      assert.equal(result.status, 0, result.stderr);
      result = run('--check', 'v0.1.2');
      assert.equal(result.status, 0, result.stderr);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

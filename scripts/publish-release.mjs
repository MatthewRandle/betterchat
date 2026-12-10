import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './environment.mjs';

const kind = process.argv[2];
if (!['patch', 'minor', 'major'].includes(kind) || process.argv.length !== 3) {
  console.error('Usage: npm run release:patch, release:minor, or release:major');
  process.exit(1);
}

// Git for Windows may be installed without being on this terminal's PATH.
const git = spawnSync('git', ['--version'], { windowsHide: true }).status === 0 ? 'git'
  : [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean).map(directory => join(directory, 'Git', 'cmd', 'git.exe')).find(existsSync);

function run(executable, args) {
  if (!executable) throw new Error('Install Git or add it to PATH before publishing.');
  const result = spawnSync(executable, args, { cwd: root, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr?.trim() || `${executable} ${args[0]} failed.`);
  if (result.stderr?.trim()) console.error(result.stderr.trim());
  return result.stdout.trim();
}
const gitRun = (...args) => run(git, args);

let committed = false;
let tag;
try {
  if (gitRun('branch', '--show-current') !== 'main') throw new Error('Switch to main before publishing a release.');
  if (gitRun('diff', '--name-only', '--diff-filter=U')) throw new Error('Resolve merge conflicts before publishing.');
  run(process.execPath, ['scripts/release-version.mjs', '--check']);
  const current = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const parts = current.split('.').map(Number);
  const index = { major: 0, minor: 1, patch: 2 }[kind];
  parts[index]++;
  for (let i = index + 1; i < parts.length; i++) parts[i] = 0;
  const version = parts.join('.');
  tag = `v${version}`;
  if (gitRun('tag', '--list', tag)) throw new Error(`${tag} already exists locally. Choose a newer version.`);
  if (gitRun('ls-remote', '--exit-code', 'origin', 'refs/heads/main') === '') throw new Error('origin/main is missing.');
  if (gitRun('ls-remote', '--tags', 'origin', `refs/tags/${tag}`)) throw new Error(`${tag} is already on origin. Choose a newer version.`);
  gitRun('fetch', 'origin', 'main');
  const ancestor = spawnSync(git, ['merge-base', '--is-ancestor', 'FETCH_HEAD', 'HEAD'], { cwd: root, windowsHide: true });
  if (ancestor.status !== 0) throw new Error('main is behind or has diverged from origin/main. Pull and resolve it before publishing.');

  console.log(`Publishing ${tag}, including all current changes that are not ignored by Git.`);
  run(process.execPath, ['scripts/release-version.mjs', version]);
  gitRun('add', '--all');
  gitRun('commit', '-m', `Release ${tag}`);
  committed = true;
  gitRun('tag', tag);
  // Publish both refs together; a rejected branch push must not publish the tag.
  gitRun('push', '--atomic', 'origin', 'HEAD:refs/heads/main', `refs/tags/${tag}`);
  console.log(`Pushed ${tag}. GitHub Actions will test, build, sign, and publish the update.`);
} catch (error) {
  console.error(error.message);
  if (committed) console.error(`The release commit was kept locally. After fixing the error, ensure tag ${tag} points to it and retry: git push --atomic origin HEAD:refs/heads/main refs/tags/${tag}`);
  process.exitCode = 1;
}

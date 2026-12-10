import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

export const root = fileURLToPath(new URL('../', import.meta.url));

export function buildEnvironment() {
  const env = { ...process.env };
  const cargoHome = join(root, '.tools', 'cargo');
  const rustupHome = join(root, '.tools', 'rustup');
  const cargo = join(cargoHome, 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');

  // Also supports an ordinary system Rust installation on other machines.
  if (existsSync(cargo)) {
    env.CARGO_HOME = cargoHome;
    env.RUSTUP_HOME = rustupHome;
    const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    env[pathKey] = `${join(cargoHome, 'bin')}${delimiter}${env[pathKey] ?? ''}`;
  }

  return env;
}

export function releaseEnvironment() {
  const env = buildEnvironment();
  const flags = env.CARGO_ENCODED_RUSTFLAGS ? env.CARGO_ENCODED_RUSTFLAGS.split('\x1f') : (env.RUSTFLAGS ?? '').split(/\s+/).filter(Boolean);
  // Rust panic/source locations can otherwise embed the publisher's home path.
  for (const [directory, replacement] of [[homedir(), '~'], [root.replace(/[\\/]$/, ''), '.']]) {
    const variants = new Set([directory, directory.replaceAll('\\', '/')]);
    if (/^[A-Z]:/.test(directory)) { variants.add(directory[0].toLowerCase() + directory.slice(1)); variants.add((directory[0].toLowerCase() + directory.slice(1)).replaceAll('\\', '/')); }
    for (const path of variants) flags.push(`--remap-path-prefix=${path}=${replacement}`);
  }
  if (process.platform === 'win32') flags.push('-C', 'link-arg=/PDBALTPATH:%_PDB%');
  env.CARGO_ENCODED_RUSTFLAGS = flags.join('\x1f');
  return env;
}

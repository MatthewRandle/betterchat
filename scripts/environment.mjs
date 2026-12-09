import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

// Linux CI and Docker use the same binary and integrity pin as the workspace.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import pkg from '../package.json' with { type: 'json' };

const version = /^pnpm@(\d+\.\d+\.\d+)$/.exec(pkg.packageManager)?.[1];
if (!version || process.platform !== 'linux') throw new Error('Expected Linux and an exact pnpm version');

const name = `exe.linux-${process.arch}`;
const lock = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8');
const key = `  '@pnpm/${name}@${version}':`;
const entry = lock.split(key)[1];
const expected = /^\r?\n    resolution: \{integrity: sha512-([a-zA-Z0-9+/=]+)\}/.exec(entry)?.[1];
if (!expected) throw new Error(`Missing integrity for ${name}@${version}`);

const response = await fetch(`https://registry.npmjs.org/@pnpm/${name}/-/${name}-${version}.tgz`, {
  redirect: 'error',
});
if (!response.ok) throw new Error(`Failed to download pnpm (HTTP ${response.status})`);
const archive = Buffer.from(await response.arrayBuffer());
if (createHash('sha512').update(archive).digest('base64') !== expected) {
  throw new Error('pnpm archive integrity mismatch');
}
const bin = join(homedir(), '.local/bin');
mkdirSync(bin, { recursive: true });
execFileSync('tar', ['-xzf', '-', '-C', bin, '--strip-components=1', 'package/pnpm'], { input: archive });

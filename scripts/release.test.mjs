import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { releaseCompose, releaseImage } from './release.mjs';

test('only version tags produce a release image', () => {
  assert.deepEqual(releaseImage('Example', 'v1.0.2'), { image: 'ghcr.io/example/stowfinch:v1.0.2', prerelease: false });
  assert.deepEqual(releaseImage('Example', 'v0.1.0-rc.1+build.03'), {
    image: 'ghcr.io/example/stowfinch:v0.1.0-rc.1_build.03',
    prerelease: true,
  });
  for (const tag of ['latest', 'v1', 'v1.0', 'v01.0.0', 'v1.0.0-01', 'v1.0.0-rc..1', 'v1.0.0+', 'v1.2.3/branch']) {
    assert.throws(() => releaseImage('Example', tag));
  }
});

test('the release Compose file runs without source and keeps all three required mounts', () => {
  const pin = 'ghcr.io/example/stowfinch@sha256:' + 'a'.repeat(64);
  const input = releaseCompose(pin);
  const env = {
    ...process.env,
    DATABASE_URL: 'postgresql://example/db',
    JWT_SECRET: 'example',
    FILES_PATH: '/test/files',
    STORAGE_PATH: '/test/storage',
    APPDATA_PATH: '/test/appdata',
  };
  function config(...flags) {
    const output = execFileSync(
      'docker',
      ['compose', '--env-file', '.env.example', '-f', '-', 'config', '--format', 'json', ...flags],
      { input, env, encoding: 'utf8' }
    );
    return JSON.parse(output);
  }

  const { services } = config();
  assert.deepEqual(Object.keys(services), ['app']);
  const { app } = services;
  assert.equal(app.build, undefined);
  assert.equal(app.image, pin);
  assert.equal(app.environment.DATABASE_URL, env.DATABASE_URL);
  assert.equal(app.environment.JWT_SECRET, env.JWT_SECRET);
  assert.equal(app.read_only, true);
  assert.deepEqual(app.volumes.map((mount) => mount.target).sort(), ['/data/appdata', '/data/files', '/data/storage']);

  // Compose 2.38.2 omits false bind options from resolved JSON. Check the explicit setting before interpolation.
  for (const { type, target, bind } of config('--no-interpolate').services.app.volumes) {
    assert.equal(type, 'bind', target);
    assert.equal(bind?.create_host_path, false, `${target} must set bind.create_host_path to false`);
  }
});

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const sourceRoot = fileURLToPath(new URL('..', import.meta.url));
const versionFiles = [
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'package.json',
  'package-lock.json',
];

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function writeVersionFiles(root, version) {
  const files = {
    'src-tauri/tauri.conf.json': `${JSON.stringify({ productName: 'Murmur', version }, null, 2)}\n`,
    'src-tauri/Cargo.toml': `[package]\nname = "murmuration-visualizer"\nversion = "${version}"\nedition = "2021"\n`,
    'src-tauri/Cargo.lock': `[[package]]\nname = "murmuration-visualizer"\nversion = "${version}"\n`,
    'package.json': `${JSON.stringify({ name: 'murmuration-visualizer', version }, null, 2)}\n`,
    'package-lock.json': `${JSON.stringify({
      name: 'murmuration-visualizer',
      version,
      lockfileVersion: 3,
      packages: {
        '': { name: 'murmuration-visualizer', version },
        'node_modules/example': { version: '1.0.0' },
      },
    }, null, 2)}\n`,
  };
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function makeRepo(t, version) {
  const root = mkdtempSync(join(tmpdir(), 'murmur-version-'));
  t.after(() => {
    const resolved = realpathSync(root);
    assert.equal(dirname(resolved), realpathSync(tmpdir()));
    rmSync(resolved, { recursive: true, force: true });
  });
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Version Test');
  git(root, 'config', 'user.email', 'version-test@example.invalid');
  mkdirSync(join(root, '.githooks'));
  git(root, 'config', 'core.hooksPath', '.githooks');
  writeVersionFiles(root, version);
  git(root, 'add', ...versionFiles);
  git(root, 'commit', '-q', '-m', 'baseline');

  for (const path of ['.githooks/pre-commit', 'scripts/bump-version.mjs']) {
    const source = join(sourceRoot, path);
    if (existsSync(source)) {
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      if (path.endsWith('pre-commit')) chmodSync(target, 0o755);
    }
  }
  return root;
}

function committedVersions(root) {
  const read = (path) => git(root, 'show', `HEAD:${path}`);
  const tauri = JSON.parse(read('src-tauri/tauri.conf.json'));
  const cargo = read('src-tauri/Cargo.toml').match(/^version = "([^"]+)"/m)?.[1];
  const cargoLock = read('src-tauri/Cargo.lock').match(/^version = "([^"]+)"/m)?.[1];
  const npm = JSON.parse(read('package.json'));
  const npmLock = JSON.parse(read('package-lock.json'));
  return [tauri.version, cargo, cargoLock, npm.version, npmLock.version, npmLock.packages[''].version];
}

test('explicit 1.0.0 commit is preserved, then each new commit bumps the patch', (t) => {
  const root = makeRepo(t, '0.1.0');
  writeVersionFiles(root, '1.0.0');
  git(root, 'add', ...versionFiles);
  git(root, 'commit', '-q', '-m', 'start 1.0.0');
  assert.deepEqual(committedVersions(root), Array(6).fill('1.0.0'));

  git(root, 'commit', '-q', '--allow-empty', '-m', 'next change');
  assert.deepEqual(committedVersions(root), Array(6).fill('1.0.1'));
  assert.equal(JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages['node_modules/example'].version, '1.0.0');
  assert.equal(git(root, 'status', '--porcelain', '--', ...versionFiles), '');
});

test('patch 99 carries into the minor part without leading zeroes', (t) => {
  const root = makeRepo(t, '1.0.99');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'roll over');
  assert.deepEqual(committedVersions(root), Array(6).fill('1.1.0'));
});

test('the hook refuses to increase the major part automatically', (t) => {
  const root = makeRepo(t, '1.99.99');
  const result = spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'overflow'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /major version/i);
  assert.deepEqual(committedVersions(root), Array(6).fill('1.99.99'));
});

test('the hook does not stage unrelated edits in a version file', (t) => {
  const root = makeRepo(t, '1.0.0');
  writeFileSync(join(root, 'package.json'), `${readFileSync(join(root, 'package.json'), 'utf8')}\n`);
  const result = spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'partial version edit'], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unstaged changes/i);
  assert.deepEqual(committedVersions(root), Array(6).fill('1.0.0'));
});

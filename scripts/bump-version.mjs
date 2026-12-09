import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const paths = [
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'package.json',
  'package-lock.json',
];

function read(path) {
  return readFileSync(join(root, path), 'utf8');
}

function parseVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  if (!match) throw new Error(`Expected a decimal major.minor.patch version, got ${value}`);
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => !Number.isSafeInteger(part))) {
    throw new Error(`Version contains an unsafe integer: ${value}`);
  }
  if (parts[1] > 99 || parts[2] > 99) {
    throw new Error(`Minor and patch must each be between 0 and 99: ${value}`);
  }
  return parts;
}

function cargoVersion(content, path) {
  const pattern = path.endsWith('Cargo.lock')
    ? /^\[\[package\]\]\r?\nname = "murmuration-visualizer"\r?\nversion = "([^"]+)"/m
    : /^\[package\]\r?\nname = "murmuration-visualizer"\r?\nversion = "([^"]+)"/m;
  const match = pattern.exec(content);
  if (!match) throw new Error(`Could not find the app package version in ${path}`);
  return match[1];
}

function readVersions(contents) {
  const tauri = JSON.parse(contents[0]);
  const npm = JSON.parse(contents[3]);
  const lock = JSON.parse(contents[4]);
  return [
    tauri.version,
    cargoVersion(contents[1], paths[1]),
    cargoVersion(contents[2], paths[2]),
    npm.version,
    lock.version,
    lock.packages?.['']?.version,
  ];
}

function nextVersion([major, minor, patch]) {
  if (patch < 99) return `${major}.${minor}.${patch + 1}`;
  if (minor < 99) return `${major}.${minor + 1}.0`;
  throw new Error('Version 1.99.99 is exhausted; increase the major version manually');
}

function replaceCargoVersion(content, path, version) {
  const prefix = path.endsWith('Cargo.lock')
    ? /^(\[\[package\]\]\r?\nname = "murmuration-visualizer"\r?\nversion = ")[^"]+(".*)$/m
    : /^(\[package\]\r?\nname = "murmuration-visualizer"\r?\nversion = ")[^"]+(".*)$/m;
  return content.replace(prefix, `$1${version}$2`);
}

function formatJson(value, original) {
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(value, null, 2).replace(/\n/g, newline) + newline;
}

function updateContents(contents, version) {
  const tauri = JSON.parse(contents[0]);
  tauri.version = version;
  const npm = JSON.parse(contents[3]);
  npm.version = version;
  const lock = JSON.parse(contents[4]);
  lock.version = version;
  lock.packages[''].version = version;
  return [
    formatJson(tauri, contents[0]),
    replaceCargoVersion(contents[1], paths[1], version),
    replaceCargoVersion(contents[2], paths[2], version),
    formatJson(npm, contents[3]),
    formatJson(lock, contents[4]),
  ];
}

function runGit(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

function main() {
  const contents = paths.map(read);
  const versions = readVersions(contents);
  const current = versions[0];
  parseVersion(current);
  if (versions.some((version) => version !== current)) {
    throw new Error(`App versions disagree: ${versions.join(', ')}`);
  }

  const unstaged = spawnSync('git', ['diff', '--quiet', '--', ...paths], { cwd: root });
  if (unstaged.status === 1) {
    throw new Error('Version files have unstaged changes; stage them before committing');
  }
  if (unstaged.status !== 0) throw new Error('Could not check version files for unstaged changes');

  const previous = JSON.parse(runGit(['show', 'HEAD:src-tauri/tauri.conf.json'])).version;
  const currentParts = parseVersion(current);
  const previousParts = parseVersion(previous);
  const comparison = currentParts.findIndex((part, i) => part !== previousParts[i]);
  if (comparison >= 0) {
    if (currentParts[comparison] < previousParts[comparison]) {
      throw new Error(`Version must increase from ${previous}, got ${current}`);
    }
    console.log(`[pre-commit] Keeping explicit version ${current}`);
    return;
  }

  const next = nextVersion(currentParts);
  const updated = updateContents(contents, next);
  for (let i = 0; i < paths.length; i++) {
    if (updated[i] !== contents[i]) writeFileSync(join(root, paths[i]), updated[i]);
  }
  runGit(['add', '--', ...paths]);
  console.log(`[pre-commit] Version ${current} -> ${next}`);
}

try {
  main();
} catch (error) {
  console.error(`[pre-commit] ${error.message}`);
  process.exitCode = 1;
}

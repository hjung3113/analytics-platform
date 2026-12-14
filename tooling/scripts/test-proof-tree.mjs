import { execFileSync } from 'node:child_process';
import {
  closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

export const read = (file) => readFileSync(file, 'utf8');
export const inside = (root, file) => file === root || file.startsWith(root + sep);
export const git = (cwd, ...args) => execFileSync('git', ['--no-optional-locks', ...args], {
  cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
}).trimEnd();
export const requireThat = (condition, message) => { if (!condition) throw new Error(message); };

function copySource(root, tree, file) {
  const from = join(root, file);
  const to = join(tree, file);
  let info;
  try { info = lstatSync(from); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return;
  }
  mkdirSync(dirname(to), { recursive: true });
  if (info.isSymbolicLink()) {
    const target = resolve(dirname(from), readlinkSync(from));
    requireThat(inside(root, target), `저장소 밖을 가리키는 링크입니다: ${file}`);
    symlinkSync(relative(dirname(from), target), to);
  } else if (info.isFile()) {
    requireThat(inside(root, realpathSync(from)), `저장소 밖을 가리키는 파일입니다: ${file}`);
    copyFileSync(from, to);
  }
}

export function moveDependencies(dependencyDirs, from, to) {
  for (const dir of dependencyDirs) {
    mkdirSync(dirname(join(to, dir)), { recursive: true });
    renameSync(join(from, dir), join(to, dir));
  }
}

function checkLinks(tree, directory) {
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = join(entry.parentPath, entry.name);
    const target = readlinkSync(link);
    requireThat(inside(tree, resolve(dirname(link), target)), `임시 트리 밖을 가리키는 링크입니다: ${relative(tree, link)}`);
  }
}

export async function prepareTrees({ root, current, old, scratch, spec, command, testFiles, runnerFiles, namedFiles }) {
  const dependencyDirs = [];
  const changedTests = new Set();
  mkdirSync(current);
  const workFiles = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean);
  const files = new Set([...workFiles, ...testFiles, ...runnerFiles, ...spec.faults.map(({ file }) => file)]);
  for (const file of files) copySource(root, current, file);
  if (spec.before) {
    mkdirSync(old);
    const archive = join(scratch, 'before.tar');
    const fd = openSync(archive, 'w');
    try { await command('git', ['archive', spec.before], { cwd: root, stdout: fd }); } finally { closeSync(fd); }
    await command('tar', ['-xf', archive, '-C', old], { cwd: scratch });
    rmSync(archive);
    checkLinks(old, old);
    const lock = 'pnpm-lock.yaml';
    requireThat(existsSync(join(old, lock)) === existsSync(join(current, lock))
      && (!existsSync(join(old, lock)) || read(join(old, lock)) === read(join(current, lock))),
    'before의 pnpm 잠금 파일이 다릅니다. 해당 잠금 파일의 설치가 필요합니다.');
    for (const file of testFiles) {
      const target = join(old, file);
      const changed = !existsSync(target) || !lstatSync(realpathSync(target)).isFile() || read(target) !== read(join(current, file));
      if (changed) changedTests.add(file);
      if (!changed && !namedFiles.has(file)) continue;
      rmSync(target, { force: true });
      copySource(current, old, file);
    }
  }
  for (const file of new Set(['package.json', ...files])) {
    if (basename(file) !== 'package.json') continue;
    const dir = join(dirname(file), 'node_modules');
    if (!existsSync(join(root, dir))) continue;
    requireThat(!lstatSync(join(root, dir)).isSymbolicLink(), `별도 node_modules 설치가 필요합니다: ${dir}`);
    const to = join(current, dir);
    mkdirSync(dirname(to), { recursive: true });
    const options = process.platform === 'darwin' ? ['-cRP'] : ['-a', '--reflink=auto'];
    await command('cp', [...options, join(root, dir), to], { cwd: scratch });
    checkLinks(current, to);
    dependencyDirs.push(dir);
  }
  return { dependencyDirs, changedTests };
}

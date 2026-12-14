import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { git, inside, read, requireThat } from './test-proof-tree.mjs';

const json = (file) => JSON.parse(read(file));

// Read literal references without executing test or config code.
function tokenize(source) {
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|[^\s]/g;
  return [...source.matchAll(token)].map(([part]) => part).filter((part) => !/^\/[/\*]/.test(part));
}

const literal = (part) => /^['"`]/.test(part ?? '') && !part.includes('${');

export function scan(source) {
  const tokens = tokenize(source);
  const imports = [];
  const mocks = [];
  const spies = [];
  for (const [index, part] of tokens.entries()) {
    const [next, method, open, argument, paren, dynamic] = tokens.slice(index + 1, index + 7);
    if (['from', 'import'].includes(part) && literal(next)) imports.push(next.slice(1, -1));
    const mockArgument = ['mock', 'doMock'].includes(tokens[index - 2]);
    if (!mockArgument && ['import', 'require'].includes(part) && next === '(' && literal(method)) imports.push(method.slice(1, -1));
    if (part !== 'vi' || next !== '.' || open !== '(') continue;
    if (['mock', 'doMock'].includes(method)) {
      const target = argument === 'import' && paren === '(' ? dynamic : argument;
      mocks.push(literal(target) ? target.slice(1, -1) : '<동적 경로>');
    }
    if (method === 'spyOn') {
      const comma = tokens.indexOf(',', index + 4);
      if (comma >= 0) spies.push(`${tokens.slice(index + 4, comma).join('')}, ${tokens[comma + 1]}`);
    }
  }
  return { imports, mocks, spies };
}

const support = /(?:^|\/)(?:test|__tests__|__fixtures__|__mocks__|test-support|testing|tests-kit|fixtures)(?:\/|\.)|(?:^|[./-])test-(?:setup|support)\./;
const snapshot = /(?:^|\/)__snapshots__\//;
export const codeFile = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const testFile = /\.(?:test|spec)\.[^/]+$/;
export const databaseVariable = (name) =>
  /(?:^|_)(?:DATABASE|DB|PG|POSTGRES(?:QL)?|MSSQL|MYSQL|REHEARSAL)(?:_|$)|^PG[A-Z]+$|^WORKSPACE_ID$/.test(name);
const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs', '.json'];
export function resolveModule(root, importer, specifier) {
  const directory = dirname(join(root, importer));
  let target;
  if (specifier.startsWith('.')) target = resolve(directory, specifier);
  if (specifier.startsWith('@ap/')) {
    const [scope, name, ...subpath] = specifier.split('/');
    for (let dir = directory; inside(root, dir); dir = dirname(dir)) {
      const pkg = join(dir, 'node_modules', scope, name);
      if (!existsSync(join(pkg, 'package.json'))) continue;
      const { exports, module, main } = json(join(pkg, 'package.json'));
      const key = subpath.length ? `./${subpath.join('/')}` : '.';
      let entry = exports?.[key] ?? (key === '.' ? exports : undefined);
      while (entry && typeof entry === 'object') entry = entry.import ?? entry.default ?? entry.node;
      target = resolve(pkg, entry ?? (subpath.length ? subpath.join('/') : module ?? main ?? 'index'));
      break;
    }
  }
  if (!target) return;
  const stem = target.replace(/\.[cm]?jsx?$/, '');
  const candidates = [target, ...extensions.flatMap((ext) => [stem + ext, join(target, 'index' + ext)])];
  for (const candidate of candidates) {
    if (existsSync(candidate) && lstatSync(realpathSync(candidate)).isFile() && inside(root, realpathSync(candidate))) {
      return relative(root, realpathSync(candidate));
    }
  }
}

export function packageDir(root, file) {
  let dir = dirname(file);
  while (dir !== '.' && !existsSync(join(root, dir, 'package.json'))) dir = dirname(dir);
  return dir;
}

export function testScript(root, directory, before) {
  const manifest = join(root, directory, 'package.json');
  const path = relative(root, manifest);
  const contents = before
    ? (git(root, 'ls-tree', '--name-only', before, '--', path) ? git(root, 'show', `${before}:${path}`) : '{}')
    : (existsSync(manifest) ? read(manifest) : '{}');
  const script = JSON.parse(contents).scripts?.test;
  if (script === undefined) return { preSteps: [], prefix: '', flags: '' };
  const error = `${path}: 지원하지 않는 test 명령입니다: ${JSON.stringify(script)}`;
  requireThat(typeof script === 'string' && !/[\r\n]/.test(script), error);
  const commands = script.split('&&').map((segment) => segment.trim());
  const preSteps = commands.slice(0, -1);
  const runs = commands.map((segment, index) => {
    // Recognize literal words and quoted fragments. The shell still expands the supported segments.
    const word = /(?:[^\s'"\\]|"[^"]*"|'[^']*')+/g;
    requireThat(segment && !/[;|&`<>\n\r()]/.test(segment) && !segment.replace(word, '').trim(), error);
    const words = [...segment.matchAll(word)];
    requireThat(!words.some(([text]) => text.startsWith('#')), error);
    if (index < preSteps.length) {
      // Preparation runs in a separate shell. Refuse commands whose shell state would be lost.
      const [program] = words.find(([text]) => !/^[A-Za-z_]\w*=/.test(text)) ?? [];
      const shellState = /^(?:\.|source|cd|export|unset|set|read|readonly|umask|ulimit|alias|unalias|hash|trap|shift|getopts|eval|exec|return|exit|command|builtin)$/;
      requireThat(/^[\w./-]+$/.test(program ?? '') && !shellState.test(program)
        && !words.some(([text]) => text === 'vitest'), error);
    }
    return words.filter(([text], index) => text === 'vitest' && words[index + 1]?.[0] === 'run');
  });
  requireThat(runs.slice(0, -1).every((matches) => !matches.length) && runs.at(-1).length === 1, error);
  const last = commands.at(-1);
  const [vitest] = runs.at(-1);
  const prefix = last.slice(0, vitest.index).trimEnd();
  requireThat(!/(?:^|[\s/'"])(?:npx|pnpm)(?=[\s'"]|$)/.test(prefix), error);
  return { preSteps, prefix, flags: last.slice(vitest.index).replace(/^vitest\s+run/, ''), script };
}

function setupPaths(source) {
  const tokens = tokenize(source);
  return tokens.flatMap((part, index) => {
    if (!['setupFiles', 'globalSetup'].includes(part.replace(/^['"]|['"]$/g, '')) || tokens[index + 1] !== ':') return [];
    const start = index + 2;
    if (literal(tokens[start])) return [tokens[start].slice(1, -1)];
    if (tokens[start] !== '[') return [];
    const end = tokens.indexOf(']', start + 1);
    return tokens.slice(start + 1, end).filter(literal).map((path) => path.slice(1, -1));
  });
}

function oracle(root, tests, entries) {
  const imports = new Map();
  const importsOf = (file) => {
    if (!codeFile.test(file)) return [];
    if (!imports.has(file)) {
      imports.set(file, scan(read(join(root, file))).imports.flatMap((specifier) => {
        const target = resolveModule(root, file, specifier);
        return target ? [{ target, specifier }] : [];
      }));
    }
    return imports.get(file);
  };
  const importersByPackage = new Map();
  const importers = (file) => {
    const directory = packageDir(root, file);
    if (!importersByPackage.has(directory)) {
      const byTarget = new Map();
      const tracked = git(root, 'ls-files', '-z', '--cached', '--', directory).split('\0');
      for (const path of tracked) {
        if (!codeFile.test(path) || testFile.test(path) || packageDir(root, path) !== directory
          || !existsSync(join(root, path)) || !inside(root, realpathSync(join(root, path)))) continue;
        for (const { target } of importsOf(path)) {
          if (!byTarget.has(target)) byTarget.set(target, []);
          byTarget.get(target).push(path);
        }
      }
      importersByPackage.set(directory, byTarget);
    }
    return importersByPackage.get(directory).get(file) ?? [];
  };
  const seeds = new Set([...tests, ...entries]);
  const nominated = (file) => support.test(file) || testFile.test(file);
  // A conventional name yields to real use: a chain of imports that starts in product code. Other helpers do not count.
  const isProduct = (file, seen = new Set([file])) => importers(file).some((path) => {
    if (seeds.has(path) || seen.has(path)) return false;
    seen.add(path);
    return !nominated(path) || isProduct(path, seen);
  });
  const walk = (start) => {
    const visited = new Set(start);
    for (const file of visited) {
      for (const { target, specifier } of importsOf(file)) {
        if (!visited.has(target) && (nominated(target) || support.test(specifier)) && !isProduct(target)) visited.add(target);
      }
    }
    return visited;
  };
  const members = walk(seeds);
  // Tests read expected data by path, which the import walk cannot see. The directory convention names it.
  // A shipped file outside those directories stays product, also when a test compares it with its source: drift in it is a real fault.
  const files = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0');
  for (const file of files) {
    if (codeFile.test(file) || !(support.test(file) || snapshot.test(file)) || !existsSync(join(root, file))) continue;
    if (!isProduct(file)) members.add(file);
  }
  for (const file of walk(tests)) {
    const source = read(join(root, file));
    const envKeys = source.matchAll(/\bprocess\s*\.\s*env\s*(?:\.\s*|\[\s*['"])([A-Z][A-Z0-9_]*)\b/g);
    const databaseTest = /^apps\/platform-api\/.*\.(?:integration|rehearsal)\.test\./.test(file)
      || Array.from(envKeys, ([, key]) => key).some(databaseVariable);
    requireThat(!databaseTest, `DB가 필요한 통합 시험은 지원하지 않습니다: ${file}`);
  }
  return members;
}

export function discover(root, spec) {
  const tests = spec.tests.map(({ file }) => file);
  const directories = new Map(tests.map((file) => [file, packageDir(root, file)]));
  const packages = new Map();
  const entries = new Set();
  const defaults = ['vitest.config', 'vite.config'].flatMap((stem) =>
    ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'].map((ext) => stem + ext));
  for (const directory of new Set(directories.values())) {
    const manifest = join(directory, 'package.json');
    const path = defaults.map((name) => join(root, directory, name)).find(existsSync);
    const config = path && inside(root, realpathSync(path)) ? relative(root, realpathSync(path)) : null;
    packages.set(directory, {
      config,
      current: testScript(root, directory),
      before: spec.before && testScript(root, directory, spec.before),
    });
    if (!config) continue;
    entries.add(config);
    for (const setup of setupPaths(read(join(root, config)))) {
      const entry = resolveModule(root, manifest, setup.startsWith('@ap/') ? setup : './' + setup);
      if (entry) entries.add(entry);
    }
  }
  const oracleFiles = oracle(root, tests, entries);
  for (const { file } of spec.faults) {
    requireThat(!oracleFiles.has(file) && !testFile.test(file) && basename(file) !== 'package.json',
      `변이는 제품 코드에만 적용할 수 있습니다: ${file}`);
  }
  return { oracleFiles, directories, packages };
}

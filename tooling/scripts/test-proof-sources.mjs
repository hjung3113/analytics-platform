import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { inside, read, requireThat } from './test-proof-tree.mjs';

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
const testFile = /\.(?:test|spec)\.[^/]+$/;
const configFile = /(?:^|\/)(?:vitest(?:\.[^/]+)?|vite)\.config\.[^/]+$/;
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

function sources(root, file, visited, { checkDatabase }) {
  if (visited.has(file)) return visited;
  visited.add(file);
  const source = read(join(root, file));
  if (checkDatabase) {
    const envKeys = source.matchAll(/\bprocess\s*\.\s*env\s*(?:\.\s*|\[\s*['"])([A-Z][A-Z0-9_]*)\b/g);
    const databaseTest = /^apps\/platform-api\/.*\.(?:integration|rehearsal)\.test\./.test(file)
      || Array.from(envKeys, ([, key]) => key).some(databaseVariable);
    requireThat(!databaseTest, `DB가 필요한 통합 시험은 지원하지 않습니다: ${file}`);
  }
  for (const specifier of scan(source).imports) {
    const imported = resolveModule(root, file, specifier);
    if (imported && (support.test(imported) || support.test(specifier) || testFile.test(imported))) {
      sources(root, imported, visited, { checkDatabase });
    }
  }
  return visited;
}

export function packageDir(root, file) {
  let dir = dirname(file);
  while (dir !== '.' && !existsSync(join(root, dir, 'package.json'))) dir = dirname(dir);
  return dir;
}

export function testScript(root, directory) {
  const manifest = join(root, directory, 'package.json');
  const script = existsSync(manifest) ? json(manifest).scripts?.test : undefined;
  const commands = (script ?? '').split(/\s*&&\s*/);
  const vitest = commands.findIndex((command) => /\bvitest(?:\s|$)/.test(command));
  if (vitest === -1) return {};
  const config = /(?:^|\s)(?:--config|-c)[=\s]+(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(commands[vitest]);
  return { prerequisite: commands.slice(0, vitest).join(' && '), config: config?.slice(1).find(Boolean) };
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

export function discover(root, spec) {
  const testFiles = new Set();
  const runnerFiles = new Set();
  for (const { file } of spec.tests) sources(root, file, testFiles, { checkDatabase: true });
  const packages = new Set(spec.tests.map(({ file }) => packageDir(root, file)));
  for (const directory of packages) {
    const manifest = join(directory, 'package.json');
    const { config } = testScript(root, directory);
    // Match Vitest's config lookup order for packages without an explicit --config.
    const configs = config ? [config] : ['vitest.config', 'vite.config'].flatMap((stem) =>
      ['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs'].map((ext) => stem + ext));
    const path = configs.map((name) => resolve(root, directory, name)).find(existsSync);
    if (!path || !inside(root, realpathSync(path))) continue;
    const file = relative(root, realpathSync(path));
    sources(root, file, runnerFiles, { checkDatabase: false });
    // A package's global setup can be DB-aware and run safely with the DB variables stripped.
    for (const setup of setupPaths(read(path))) {
      const entry = resolveModule(root, manifest, setup.startsWith('@ap/') ? setup : './' + setup);
      if (entry) sources(root, entry, runnerFiles, { checkDatabase: false });
    }
  }
  for (const { file } of spec.faults) {
    requireThat(!testFiles.has(file) && !runnerFiles.has(file) && !support.test(file) && !testFile.test(file) && !configFile.test(file)
      && basename(file) !== 'package.json' && !file.split('/').includes('dist'),
    `변이는 제품 코드에만 적용할 수 있습니다: ${file}`);
  }
  return { testFiles, runnerFiles };
}

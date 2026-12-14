#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';

import { git, inside, moveDependencies, prepareTrees, read, requireThat } from './test-proof-tree.mjs';

const json = (file) => JSON.parse(read(file));

function pathIn(root, file) {
  const reserved = new Set(['.git', 'node_modules']);
  const hasReservedPart = (path) => path.split(/[\\/]/).some((part) => reserved.has(part));
  requireThat(!isAbsolute(file) && !file.split(/[\\/]/).includes('..') && !hasReservedPart(file),
    `저장소 밖이거나 사용할 수 없는 경로입니다: ${file}`);
  const path = resolve(root, file);
  requireThat(inside(root, path) && existsSync(path), `파일이 없습니다: ${file}`);
  const real = realpathSync(path);
  const canonical = relative(root, real);
  requireThat(inside(root, real) && !hasReservedPart(canonical) && lstatSync(real).isFile(), `저장소 안의 파일을 지정하세요: ${file}`);
  return canonical;
}

function validate(root, spec) {
  const keys = (value, allowed, label) => {
    requireThat(value && typeof value === 'object' && !Array.isArray(value), `${label}: 객체가 필요합니다.`);
    for (const key of Object.keys(value)) requireThat(allowed.includes(key), `${label}: 알 수 없는 키 ${key}`);
  };
  keys(spec, ['before', 'tests', 'faults'], '명세');
  requireThat(Array.isArray(spec.tests) && spec.tests.length, 'tests에 시험을 하나 이상 적으세요.');
  requireThat(!Object.hasOwn(spec, 'faults') || Array.isArray(spec.faults), 'faults는 배열이어야 합니다.');
  const faults = spec.faults ?? [];
  requireThat(Object.hasOwn(spec, 'before') || faults.length, 'before 또는 faults가 필요합니다.');
  const before = Object.hasOwn(spec, 'before') && typeof spec.before === 'string' && spec.before.trim()
    ? git(root, 'rev-parse', '--verify', '--end-of-options', `${spec.before}^{commit}`) : undefined;
  requireThat(!Object.hasOwn(spec, 'before') || before, 'before에 Git 커밋을 지정하세요.');
  const rows = (items, fields) => items.map((item) => {
    keys(item, fields, '항목');
    for (const key of fields) {
      requireThat(typeof item[key] === 'string' && (key === 'replace' || item[key].length), `${key}에 문자열을 적으세요.`);
    }
    return { ...item, file: pathIn(root, item.file) };
  });
  const edits = rows(faults, ['file', 'find', 'replace', 'breaks']).map((fault) => {
    const text = read(join(root, fault.file));
    const at = text.indexOf(fault.find);
    requireThat(at >= 0 && at === text.lastIndexOf(fault.find), `${fault.file}: find가 정확히 한 번 나와야 합니다.`);
    requireThat(fault.replace !== fault.find, `${fault.file}: replace가 find와 같습니다.`);
    return { ...fault, text, at };
  });
  return { before, tests: rows(spec.tests, ['file', 'name', 'expect']), faults: edits };
}

// Tokenize literal module references without executing the test. Keep templates opaque except static import arguments.
export function scan(source) {
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|[^\s]/g;
  const tokens = [...source.matchAll(token)].map(([part]) => part).filter((part) => !/^\/[/\*]/.test(part));
  const literal = (part) => /^['"`]/.test(part ?? '') && !part.includes('${');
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

const support = /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|test-support|testing|tests-kit|fixtures)(?:\/|\.)|(?:^|[./-])test-(?:setup|support)\./;
const database = /\bprocess\s*\.\s*env\s*(?:\.\s*|\[\s*['"])(?:DATABASE_URL(?:_MIGRATE)?|TEST_DATABASE_URL)\b/;
const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs', '.json'];
function resolveModule(root, importer, specifier) {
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

function sources(root, file, visited = new Set()) {
  if (visited.has(file)) return visited;
  visited.add(file);
  const source = read(join(root, file));
  requireThat(!database.test(source) && !/^apps\/platform-api\/.*\.integration\.test\./.test(file),
    `DB가 필요한 통합 시험은 지원하지 않습니다: ${file}`);
  for (const specifier of scan(source).imports) {
    const imported = resolveModule(root, file, specifier);
    if (imported && support.test(imported)) sources(root, imported, visited);
  }
  return visited;
}

// Chai, Testing Library queries and jest-dom matchers (a plain Error whose message starts with `expect(`).
const assertionError = /^(?:AssertionError\b|TestingLibraryElementError\b|Error: expect\()/;

export function judge(report, test, mode) {
  const file = report.testResults.find((result) => result.name === test.file);
  const all = file?.assertionResults ?? [];
  const fullNameOf = ({ fullName, ancestorTitles, title }) => ancestorTitles ? [...ancestorTitles, title].join(' > ') : fullName;
  const matches = all.filter((testCase) => fullNameOf(testCase) === test.name);
  const candidates = all.map(fullNameOf);
  const row = (status, detail = {}) => ({ ...test, status, ...detail });
  if (report.error || file?.message) return row('suite-error', { detail: report.error || file.message });
  if (matches.length !== 1) return row(matches.length ? 'ambiguous' : 'missing', { candidates });
  const { status } = matches[0];
  const failureMessages = matches[0].failureMessages?.map(stripVTControlCharacters);
  if (status === 'passed') return row('passed');
  if (status !== 'failed') return row('skipped', { detail: status });
  const detail = failureMessages?.join('\n') ?? '';
  const loadError = /^(?:SyntaxError\b|(?:Type)?Error(?: \[[^\]]+\])?: (?:Cannot find (?:module|package)|Failed to (?:load|resolve) (?:url|import)))|\bERR_(?:MODULE_NOT_FOUND|UNSUPPORTED_TYPESCRIPT_SYNTAX)\b/;
  if (failureMessages?.some((message) => loadError.test(message))) return row('suite-error', { detail });
  if (mode === 'red' && failureMessages?.some((message) => message.split(/\n\s+at /, 1)[0].includes(test.expect))) return row('red');
  if (mode === 'fault' && failureMessages?.length && failureMessages.every((message) => assertionError.test(message))) return row('killed');
  return row({ red: 'wrong-message', fault: 'runtime-error', green: 'failed' }[mode], { detail });
}

function packageDir(root, file) {
  let dir = dirname(file);
  while (dir !== '.' && !existsSync(join(root, dir, 'package.json'))) dir = dirname(dir);
  return dir;
}

const runner = `
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [file, pattern, out] = JSON.parse(process.argv[1]);
const require = createRequire(pathToFileURL(process.cwd() + '/package.json'));
const { startVitest } = await import(pathToFileURL(require.resolve('vitest/node')));
await startVitest('test', [], {
  run: true, watch: false, include: [file],
  testNamePattern: pattern, update: 'none', coverage: { enabled: false },
  reporters: ['json', { onTestRunEnd(modules, errors) {
    const suiteErrors = modules.flatMap((module) => [...module.errors(),
      ...[...module.children.allSuites()].flatMap((suite) => suite.errors())]);
    const failures = [...errors, ...suiteErrors];
    if (failures.length) writeFileSync(out + '.error', failures.map(e => e.message || String(e)).join('\\n'));
  } }], outputFile: { json: out },
});
`;

const regexLiteral = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const globLiteral = (text) => text.replace(/[()[\]{}*?!]/g, '\\$&');

async function proof(root, spec, context) {
  const { scratch, command, result } = context;
  const current = join(scratch, 'current');
  const old = join(scratch, 'before');
  const groups = Map.groupBy(spec.tests, ({ file }) => file);
  const time = async (check, operation) => {
    const start = performance.now();
    let rows = [];
    try { rows = await operation(); return rows; } finally {
      result.steps.push({ check, ms: Math.round(performance.now() - start), rows });
    }
  };
  const testFiles = new Set();
  let trees;
  await time('setup', async () => {
    for (const file of groups.keys()) sources(root, file, testFiles);
    trees = await prepareTrees({ root, current, old, scratch, spec, command, testFiles, namedFiles: groups });
    return [];
  });

  const envFor = (tree) => {
    const env = { ...process.env, PWD: tree, INIT_CWD: tree, TMPDIR: scratch, VITEST_SKIP_INSTALL_CHECKS: '1' };
    for (const [key, value] of Object.entries(env)) {
      if (/^(?:GIT_|NODE_PATH$|NODE_OPTIONS$|DATABASE_URL|TEST_DATABASE_URL|WORKSPACE_ID$)/.test(key)) delete env[key];
      else if (inside(root, value)) env[key] = join(tree, relative(root, value));
    }
    env.PATH = (env.PATH ?? '').split(':').map((dir) => inside(root, dir) ? join(tree, relative(root, dir)) : dir).join(':');
    return env;
  };
  const run = async (tree, mode) => {
    const rows = [];
    for (const [file, tests] of groups) {
      const packagePath = packageDir(tree, file);
      const cwd = join(tree, packagePath);
      const out = join(scratch, 'vitest.json');
      for (const path of [out, out + '.error']) rmSync(path, { force: true });
      const names = tests.map(({ name }) => regexLiteral(name)).join('|');
      const args = JSON.stringify([globLiteral(relative(cwd, join(tree, file))), `^(?:${names})$`, out]);
      const execution = await command(process.execPath, ['--input-type=module', '-e', runner, args], { cwd, env: envFor(tree), allowFailure: true });
      requireThat(existsSync(out), `Vitest 결과가 없습니다: ${file}\n${execution.stderr}`);
      const report = json(out);
      requireThat(Array.isArray(report.testResults), 'Vitest JSON 결과 형식이 다릅니다.');
      for (const entry of report.testResults) entry.name = relative(tree, resolve(cwd, entry.name));
      requireThat(report.testResults.every((entry) => entry.name === file), `지정하지 않은 파일이 실행됐습니다: ${file}`);
      if (existsSync(out + '.error')) report.error = read(out + '.error');
      const outcomes = tests.map((test) => judge(report, test, mode));
      requireThat(!execution.code || outcomes.some(({ status }) => status !== 'passed'), `Vitest 실행 오류: ${file}\n${execution.stderr}`);
      rows.push(...outcomes);
    }
    return rows;
  };
  const green = await time('green', () => run(current, 'green'));
  if (green.some(({ status }) => ['missing', 'ambiguous'].includes(status))) return 2;
  if (green.some(({ status }) => status !== 'passed')) return 1;
  const red = spec.before ? await time('red', async () => {
    moveDependencies(trees.dependencyDirs, current, old);
    try { return await run(old, 'red'); } finally { moveDependencies(trees.dependencyDirs, old, current); }
  }) : [];
  const real = await time('real', () => [...groups.keys()].flatMap((file) => {
    const { mocks, spies } = scan(read(join(current, file)));
    const rows = [...new Set(mocks)].map((module) => {
      const target = resolveModule(current, file, module);
      const unresolved = !target && /^(?:\.|@ap\/|<)/.test(module);
      const changed = target && spec.before && (trees.changedTests.has(target)
        || !existsSync(join(old, target)) || read(join(old, target)) !== read(join(current, target)));
      const mocked = target && (changed || spec.faults.some((fault) => fault.file === target));
      return { file, module, target, status: unresolved ? 'unresolved' : (mocked ? 'mocked' : 'listed') };
    });
    const listed = [...rows, ...spies.map((module) => ({ file, module, status: 'spy' }))];
    return listed.length ? listed : [{ file, status: 'no-mocks' }];
  }));
  const faults = await time('faults', async () => {
    const rows = [];
    for (const { file, text, at, find, replace, breaks } of spec.faults) {
      const start = performance.now();
      const target = join(current, file);
      writeFileSync(target, text.slice(0, at) + replace + text.slice(at + find.length));
      let outcomes;
      try { outcomes = await run(current, 'fault'); } finally { writeFileSync(target, text); }
      const killed = outcomes.filter(({ status }) => status === 'killed');
      const valid = outcomes.every(({ status }) => ['killed', 'passed'].includes(status));
      const status = !valid ? 'invalid' : (killed.length ? 'killed' : 'survived');
      rows.push({ file, breaks, status, outcomes, ms: Math.round(performance.now() - start) });
    }
    return rows;
  });
  if (red.some(({ status }) => status !== 'red') || real.some(({ status }) => ['mocked', 'unresolved'].includes(status))
    || faults.some(({ status }) => status !== 'killed')) return 1;
  const identify = ({ file, name }) => `${file} «${name}» 실패`;
  const lines = faults.flatMap(({ breaks, outcomes }) => outcomes.filter(({ status }) => status === 'killed')
    .map((test) => `${breaks} → ${identify(test)}`));
  const evidence = lines.length ? lines : red.map((test) => `수정 전 동작 → ${identify(test)}`);
  result.proof = `변이 증명: ${evidence.join('; ').replace(/\s*\r?\n\s*/g, ' ')}`;
  return 0;
}

const labels = {
  setup: '준비', green: '현재', real: '가짜 모듈 확인', faults: '변이',
  passed: '통과', red: '기대한 실패', killed: '변이 탐지', failed: '현재 시험 실패',
  'wrong-message': '다른 이유로 실패', 'suite-error': '파일을 불러오거나 시험을 준비하는 중 오류',
  'runtime-error': '단언 이외의 오류', skipped: '건너뜀', missing: '시험 이름을 찾지 못함', ambiguous: '시험 이름이 여러 번 나옴',
  mocked: '시험할 부분을 가짜 모듈로 바꿈', unresolved: '가짜 모듈 경로를 확인할 수 없음', listed: '가짜 모듈', spy: 'spyOn 참고', 'no-mocks': '가짜 모듈 없음',
  invalid: '잘못된 변이', survived: '변이 후에도 통과',
};
const cell = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
function print(result) {
  for (const { check, ms, rows } of result.steps) {
    console.log(`\n${check === 'red' ? '수정 전' : labels[check]} (${ms} ms)`);
    if (!rows.length) continue;
    console.log('| 항목 | 결과 | 이유 |\n| --- | --- | --- |');
    for (const { file, name, module, target, breaks, status, detail, candidates, outcomes, ms: elapsed } of rows) {
      const reasons = outcomes?.map((row) => `${row.name}: ${labels[row.status]} ${row.detail?.split('\n')[0] ?? ''}`).join(', ');
      const names = candidates && (candidates.join(', ') || '후보 없음');
      const reason = detail?.split('\n')[0] || names || reasons || target;
      console.log(`| ${cell([file, name ?? module ?? breaks].filter(Boolean).join(' · '))} | ${labels[status]}${elapsed === undefined ? '' : ` (${elapsed} ms)`} | ${cell(reason)} |`);
    }
  }
  if (result.error) console.log(`오류: ${result.error}`);
  if (result.tree) console.log(`임시 폴더: ${result.tree}`);
  if (result.proof) console.log(result.proof);
}

async function main() {
  const result = { steps: [] };
  let scratch;
  let child;
  let keep;
  let interrupted;
  const stop = (signal) => {
    interrupted ??= signal;
    if (child?.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  };
  const interrupt = () => stop('SIGINT');
  const terminate = () => stop('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  const command = (program, args, { cwd, env, stdout = 'ignore', allowFailure } = {}) => new Promise((accept, reject) => {
    if (interrupted) { reject(new Error('시험을 중단했습니다.')); return; }
    child = spawn(program, args, { cwd, env, detached: true, stdio: ['ignore', stdout, 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      child = undefined;
      if (interrupted || signal || (code !== 0 && !allowFailure)) reject(new Error(`실행 실패: ${program}\n${stderr.trim()}`));
      else accept({ code, stderr: stderr.trim() });
    });
  });
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      json: { type: 'boolean' }, keep: { type: 'boolean' },
    } });
    requireThat(positionals.length === 1, '사용법: pnpm test:proof <명세.json> [--json] [--keep]');
    keep = values.keep;
    const root = git(process.cwd(), 'rev-parse', '--show-toplevel');
    const spec = validate(root, json(resolve(positionals[0])));
    const base = realpathSync(tmpdir());
    const external = inside(root, base) ? realpathSync('/tmp') : base;
    requireThat(!inside(root, external), '저장소 밖에 임시 폴더가 필요합니다.');
    scratch = mkdtempSync(join(external, 'test-proof-'));
    result.exit = await proof(root, spec, { scratch, command, result });
  } catch (error) {
    result.exit = 2;
    result.error = error.message;
  } finally {
    if (interrupted) {
      result.exit = interrupted === 'SIGINT' ? 130 : 143;
      result.error = '시험을 중단했습니다.';
      delete result.proof;
    }
    if (scratch) {
      if (keep && !interrupted) result.tree = scratch;
      else rmSync(scratch, { recursive: true, force: true });
    }
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
  process.exitCode = result.exit;
  if (process.argv.includes('--json')) console.log(JSON.stringify(result));
  else print(result);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

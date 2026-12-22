#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { setImmediate as turn, setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';

import { codeFile, databaseVariable, discover, resolveModule, scan } from './test-proof-sources.mjs';
import { git, inside, moveDependencies, prepareTrees, read, requireThat } from './test-proof-tree.mjs';

export { scan } from './test-proof-sources.mjs';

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

// Chai, Testing Library queries, the matcher expression in jest-dom's plain Error, and Vitest's snapshot mismatch.
const assertionError = /^(?:AssertionError\b|TestingLibraryElementError\b|Error: expect\([^\r\n]*\)\.(?:not\.)?to[A-Z]\w*\(|Error: Snapshot [^\r\n]+ mismatched(?:$|[\r\n]))/;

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
  if (mode === 'green') return row('failed', { detail });
  if (!failureMessages?.length || !failureMessages.every((message) => assertionError.test(message))) {
    return row('runtime-error', { detail });
  }
  if (mode === 'fault') return row('killed');
  if (failureMessages.some((message) => message.split(/\n\s+at /, 1)[0].includes(test.expect))) return row('red');
  return row('wrong-message', { detail });
}

const runner = `
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [, payload, ...flags] = process.argv;
const [file, pattern, out, script] = JSON.parse(payload);
const require = createRequire(pathToFileURL(process.cwd() + '/package.json'));
const { startVitest, parseCLI, createCLI } = await import(pathToFileURL(require.resolve('vitest/node')));
let options = {};
if (flags.length) {
  try {
    const cli = createCLI();
    cli.parse(['node', 'vitest', 'run', ...flags], { run: false });
    cli.matchedCommand.checkUnknownOptions();
    cli.matchedCommand.checkOptionValue();
    const parsed = parseCLI(['vitest', 'run', ...flags]);
    const unsupported = ['watch', 'reporter', 'outputFile', 'update', 'coverage', 'testNamePattern', 'maxWorkers',
      'exclude', 'typecheck', 'help', 'version', 'clearCache', 'listTags', 'mergeReports', 'standalone'];
    if (parsed.filter.length || parsed.options['--'].length || cli.options.run === false
      || unsupported.some(key => Object.hasOwn(parsed.options, key))) {
      throw Error('지정한 시험만 실행하는 옵션과 함께 사용할 수 없습니다.');
    }
    options = parsed.options;
  } catch (error) {
    throw Error('지원하지 않는 test 명령입니다: ' + JSON.stringify(script) + '\\n' + error.message);
  }
}
await startVitest('test', [], {
  ...options, run: true, watch: false, include: [file],
  testNamePattern: pattern, update: 'none', coverage: { enabled: false },
  reporters: ['json', { onInit(ctx) {
    writeFileSync(out + '.config', JSON.stringify(ctx.vite.config.configFile || null));
  }, onTestRunEnd(modules, errors) {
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
  const { scratch, command, result, oracleFiles, directories, packages } = context;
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
  const hash = (file) => existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex');
  const snapshots = new Map();
  let trees;
  await time('setup', async () => {
    trees = await prepareTrees({ root, current, old, scratch, spec, command, oracleFiles, namedFiles: groups });
    for (const tree of spec.before ? [current, old] : [current]) {
      snapshots.set(tree, new Map([...oracleFiles].map((file) => [file, hash(join(tree, file))])));
    }
    return [];
  });

  const envFor = (tree) => {
    const env = { ...process.env, PWD: tree, INIT_CWD: tree, TMPDIR: scratch, VITEST_SKIP_INSTALL_CHECKS: '1' };
    for (const [key, value] of Object.entries(env)) {
      if (/^(?:GIT_|NODE_PATH$|NODE_OPTIONS$)/.test(key) || databaseVariable(key)) delete env[key];
      else if (inside(root, value)) env[key] = join(tree, relative(root, value));
    }
    env.PATH = (env.PATH ?? '').split(':').map((dir) => inside(root, dir) ? join(tree, relative(root, dir)) : dir).join(':');
    return env;
  };
  const checkOracle = (tree) => {
    for (const [file, digest] of snapshots.get(tree)) {
      requireThat(hash(join(tree, file)) === digest, `시험에 쓰는 파일이 변경됐습니다: ${file}`);
    }
  };
  const stageEnv = (tree, cwd) => {
    const env = envFor(tree);
    const PATH = [join(cwd, 'node_modules/.bin'), join(tree, 'node_modules/.bin'), env.PATH].join(':');
    return { ...env, PATH, pnpm_config_verify_deps_before_run: 'false', pnpm_config_offline: 'true' };
  };
  const prepare = async (tree, mode) => {
    const notes = new Map();
    for (const [directory, scripts] of packages) {
      const preSteps = scripts[tree === old ? 'before' : 'current'].preSteps.join(' && ');
      if (!preSteps) continue;
      const cwd = join(tree, directory);
      const { code, stderr } = await command('sh', ['-c', preSteps], {
        cwd, env: stageEnv(tree, cwd), allowFailure: true,
      });
      checkOracle(tree);
      if (!code) continue;
      const note = `${directory}: 시험 준비 명령 실패 (종료 ${code}): ${preSteps}\n${stderr}`;
      requireThat(mode !== 'green', note);
      notes.set(directory, note);
    }
    return notes;
  };
  const run = async (tree, mode) => {
    const rows = [];
    const notes = await prepare(tree, mode);
    for (const [file, tests] of groups) {
      const packagePath = directories.get(file);
      const cwd = join(tree, packagePath);
      const scripts = packages.get(packagePath);
      const { prefix, flags, script } = scripts[tree === old ? 'before' : 'current'];
      const out = join(scratch, 'vitest.json');
      for (const path of [out, out + '.error', out + '.config']) rmSync(path, { force: true });
      const names = tests.map(({ name }) => regexLiteral(name)).join('|');
      const payload = JSON.stringify([globLiteral(relative(cwd, join(tree, file))), `^(?:${names})$`, out, script]);
      const args = ['--input-type=module', '-e', runner, '--', payload];
      const execution = await command('sh', ['-c', `${prefix} "$@"${flags}`, 'sh', process.execPath, ...args], {
        cwd, env: stageEnv(tree, cwd), allowFailure: true,
      });
      checkOracle(tree);
      const preStep = notes.get(packagePath);
      if (existsSync(out + '.config')) {
        const path = json(out + '.config');
        const used = path && relative(tree, realpathSync(path));
        requireThat(used === scripts.config, `확인하지 않은 Vitest 설정입니다: ${used ?? '(없음)'} · 확인한 설정: ${scripts.config ?? '(없음)'}`);
      }
      requireThat(existsSync(out), `Vitest 결과가 없습니다: ${file}\n${execution.stderr}${preStep ? '\n' + preStep : ''}`);
      requireThat(existsSync(out + '.config'), `Vitest 설정을 확인할 수 없습니다: ${file}`);
      const report = json(out);
      requireThat(Array.isArray(report.testResults), 'Vitest JSON 결과 형식이 다릅니다.');
      for (const entry of report.testResults) entry.name = relative(tree, resolve(cwd, entry.name));
      requireThat(report.testResults.every((entry) => entry.name === file), `지정하지 않은 파일이 실행됐습니다: ${file}`);
      if (existsSync(out + '.error')) report.error = read(out + '.error');
      const outcomes = tests.map((test) => judge(report, test, mode));
      if (preStep) {
        requireThat(mode !== 'red' || !outcomes.some(({ status }) => status === 'suite-error'), preStep);
        for (const row of outcomes) row.preStep = preStep;
      }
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
  const real = await time('real', () => [...oracleFiles].filter((file) => codeFile.test(file)).flatMap((file) => {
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
    return listed.length || !groups.has(file) ? listed : [{ file, status: 'no-mocks' }];
  }));
  const faults = await time('faults', async () => {
    const rows = [];
    for (const { file, text, at, find, replace, breaks } of spec.faults) {
      const start = performance.now();
      const target = join(current, file);
      writeFileSync(target, text.slice(0, at) + replace + text.slice(at + find.length));
      let outcomes;
      try { outcomes = await run(current, 'fault'); } finally { writeFileSync(target, text); }
      await prepare(current, 'green');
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
    for (const { file, name, module, target, breaks, status, detail, candidates, outcomes, preStep, ms: elapsed } of rows) {
      const reasons = outcomes?.map((row) => [`${row.name}: ${labels[row.status]}`, row.detail?.split('\n')[0],
        row.preStep?.split('\n')[0]].filter(Boolean).join(' ')).join(', ');
      const names = candidates && (candidates.join(', ') || '후보 없음');
      const reason = [detail?.split('\n')[0] || names || reasons || target, preStep?.split('\n')[0]].filter(Boolean).join(' · ');
      console.log(`| ${cell([file, name ?? module ?? breaks].filter(Boolean).join(' · '))} | ${labels[status]}${elapsed === undefined ? '' : ` (${elapsed} ms)`} | ${cell(reason)} |`);
    }
  }
  if (result.error) console.log(`오류: ${result.error}`);
  if (result.tree) console.log(`임시 폴더: ${result.tree}`);
  if (result.proof) console.log(result.proof);
}

// Signals reach their handler only when the event loop polls: the first turn may come before the poll, the second is after it.
const deliverSignals = async () => { await turn(); await turn(); };

const stopBoundMs = 10_000;

async function main() {
  const result = { steps: [] };
  let scratch;
  let keep;
  let interrupted;
  let group; // of the running command, until it closes or the group is seen gone
  let lastError;
  let endCommand;
  const signalGroup = (signal) => {
    try { process.kill(-group, signal); } catch (error) { if (error.code === 'ESRCH') group = undefined; else lastError = error; }
  };
  // Gone means ESRCH and nothing else: a member may still write files, and macOS answers EPERM for unreaped ones.
  // A process that was starved past the bound still probes once more before it gives up.
  const groupEnd = async () => {
    const end = performance.now() + stopBoundMs;
    for (let late = false; group && !late;) {
      late = performance.now() > end;
      await delay(5);
      if (group) signalGroup(0);
    }
  };
  const stop = (signal) => {
    interrupted ??= signal;
    if (group) signalGroup('SIGKILL');
    endCommand?.();
    endCommand = undefined;
  };
  // Never removed: without a handler, a later signal ends the process before it cleans up or prints.
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const command = (program, args, { cwd, env, stdout = 'ignore', allowFailure } = {}) => new Promise((accept, reject) => {
    if (interrupted) { reject(new Error('시험을 중단했습니다.')); return; }
    const child = spawn(program, args, { cwd, env, detached: true, stdio: ['ignore', stdout, 'pipe'] });
    group = child.pid;
    // An interrupted command does not wait for close: a detached helper can hold stderr open.
    endCommand = async () => { await groupEnd(); reject(new Error('시험을 중단했습니다.')); };
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (interrupted) return;
      group = endCommand = undefined;
      if (signal || (code !== 0 && !allowFailure)) reject(new Error(`실행 실패: ${program}\n${stderr.trim()}`));
      else accept({ code, stderr: stderr.trim() });
    });
  });
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      json: { type: 'boolean' }, keep: { type: 'boolean' },
    } });
    requireThat(positionals.length === 1, '사용법: pnpm --config.verify-deps-before-run=false test:proof <명세.json> [--json] [--keep]');
    keep = values.keep;
    const root = git(process.cwd(), 'rev-parse', '--show-toplevel');
    const spec = validate(root, json(resolve(positionals[0])));
    const sources = discover(root, spec);
    const base = realpathSync(tmpdir());
    const external = inside(root, base) ? realpathSync('/tmp') : base;
    requireThat(!inside(root, external), '저장소 밖에 임시 폴더가 필요합니다.');
    scratch = mkdtempSync(join(external, 'test-proof-'));
    result.exit = await proof(root, spec, { scratch, command, result, ...sources });
  } catch (error) {
    result.exit = 2;
    result.error = error.message;
  }
  await deliverSignals();
  let problem;
  if (scratch && (group || (keep && !interrupted))) result.tree = scratch;
  else if (scratch) {
    try { rmSync(scratch, { recursive: true, force: true }); } catch (error) {
      result.tree = scratch;
      result.exit = 2;
      problem = `임시 폴더를 지우지 못했습니다: ${error.message}`;
    }
    await deliverSignals();
  }
  if (group) problem = `시험 프로세스가 끝났는지 확인하지 못했습니다 (PID ${group}): ${lastError?.message ?? '오류 없이 계속 응답합니다'}`;
  if (interrupted) Object.assign(result, { exit: interrupted === 'SIGINT' ? 130 : 143, error: '시험을 중단했습니다.', proof: undefined });
  if (problem) result.error = [result.error, problem].filter(Boolean).join('\n');
  if (process.argv.includes('--json')) console.log(JSON.stringify(result));
  else print(result);
  await new Promise((done) => { process.stdout.write('', done); });
  // A natural end restores the default signal action while Node shuts down; an explicit exit does not.
  process.exit(result.exit);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();

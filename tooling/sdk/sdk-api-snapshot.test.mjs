import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { checkSnapshots, declaredFragmentPackages, parseMode } from './sdk-api-snapshot.mjs';

test('report prints additions, changes and removed entries to stdout and summary without baseline writes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ap-api-report-'));
  try {
    writeFileSync(join(directory, 'changed.api.txt'), 'before\n');
    writeFileSync(join(directory, 'stale.api.txt'), 'removed\n');
    const summaryPath = join(directory, 'summary');
    writeFileSync(summaryPath, 'earlier step\n');
    const snapshots = new Map([['changed.api.txt', 'after\n'], ['new.api.txt', 'added\n']]);
    let output = '';
    const options = { directory, report: true, summaryPath, write: text => { output += text; } };
    assert.equal(checkSnapshots(snapshots, options), 0);
    for (const line of ['-before', '+after', '+added', '-removed', '3 snapshot(s) differ']) assert.ok(output.includes(line), line);
    assert.ok(readFileSync(summaryPath, 'utf8').startsWith('earlier step\n'));
    assert.ok(readFileSync(summaryPath, 'utf8').includes(output));
    assert.equal(readFileSync(join(directory, 'changed.api.txt'), 'utf8'), 'before\n');
    assert.equal(checkSnapshots(snapshots, { ...options, report: false }), 1);
    assert.equal(checkSnapshots(new Map([['changed.api.txt', 'before\n'], ['stale.api.txt', 'removed\n']]), options), 0);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// #3489: `--declared` passes a drifted, new or stale snapshot only when a pending fragment names its package.
const KERNEL = 'kernel.root.api.txt';
const UI = 'ui.styles.css.api.txt';
const same = new Map([[KERNEL, 'kernel before\n'], [UI, 'ui before\n']]);
const kernelDrift = new Map([[KERNEL, 'kernel after\n'], [UI, 'ui before\n']]);

function fixture(snapshots) {
  const directory = mkdtempSync(join(tmpdir(), 'ap-api-declared-'));
  for (const [name, contents] of same) writeFileSync(join(directory, name), contents);
  return { directory, snapshots };
}

function run({ directory, snapshots }, declared) {
  let output = '';
  const code = checkSnapshots(snapshots, { directory, declared, summaryPath: undefined, write: (text) => { output += text; } });
  return { code, output };
}

function withFixture(context, check) {
  try { check(context); } finally { rmSync(context.directory, { recursive: true, force: true }); }
}

test('declared: drift of a package a pending fragment names passes and still prints the diff', () => {
  withFixture(fixture(kernelDrift), (context) => {
    const { code, output } = run(context, new Set(['@ap/kernel']));
    assert.equal(code, 0);
    assert.match(output, /-kernel before[\s\S]*\+kernel after/);
    assert.doesNotMatch(output, /FAILED/);
    const summaryPath = join(context.directory, 'summary');
    checkSnapshots(context.snapshots, { directory: context.directory, declared: new Set(['@ap/kernel']), summaryPath, write: () => {} });
    assert.match(readFileSync(summaryPath, 'utf8'), /### SDK public API diff[\s\S]*\+kernel after/);
  });
});

test('declared: drift of a package no fragment names fails and names the package', () => {
  // `@ap/component` is another package's whole name: it does not declare `@ap/components`.
  for (const declared of [new Set(), new Set(['@ap/ui']), new Set(['@ap/component'])]) {
    withFixture(fixture(kernelDrift), (context) => {
      const { code, output } = run(context, declared);
      assert.equal(code, 1);
      for (const part of ['FAILED', '@ap/kernel', KERNEL]) assert.ok(output.includes(part), part);
      assert.doesNotMatch(output, /@ap\/ui/);
    });
  }
});

test('declared: with no fragments any drift, new or stale snapshot fails', () => {
  for (const snapshots of [
    kernelDrift,
    new Map([...same, ['shell.frame.api.txt', 'new\n']]),
    new Map([[UI, 'ui before\n']]),
  ]) {
    withFixture(fixture(snapshots), (context) => {
      const { code } = run(context, new Set());
      assert.equal(code, 1, [...snapshots.keys()].join(','));
    });
  }
});

test('declared: a new or stale snapshot of a declared package passes', () => {
  for (const [snapshots, line] of [
    [new Map([[UI, 'ui before\n']]), /^stale snapshot: kernel\.root\.api\.txt/m],
    [new Map([[UI, 'ui before\n'], ['kernel.extra.api.txt', 'new\n']]), /^\+new/m],
  ]) {
    withFixture(fixture(snapshots), (context) => {
      const { code, output } = run(context, new Set(['@ap/kernel']));
      assert.equal(code, 0);
      assert.match(output, line);
    });
  }
});

test('declared: the fragment package cell declares packages in every form found in history', () => {
  const root = mkdtempSync(join(tmpdir(), 'ap-api-fragments-'));
  mkdirSync(join(root, 'changes'));
  const row = (issue, cell) => writeFileSync(join(root, 'changes', `${issue}.md`), `| 다음 릴리스 (#${issue}) | ${cell} | 내용 | 없음 |\n`);
  row(1, 'kernel · components · shell');
  row(2, '`@ap/kernel`, `@ap/components`');
  row(3, 'contracts, kernel');
  row(4, '`@ap/app-host`');
  row(5, '@ap/component, @ap/comp, @ap/u');
  // A subpath declares its package; other text in the cell declares nothing and does not throw.
  row(6, '`@ap/ui/styles.css`, Kernel(호스트) 2.0');
  writeFileSync(join(root, 'changes', '7-strip.md'), '| 다음 릴리스 (#7) | `@ap/chart` | 스트립 | 없음 |\n');
  try {
    assert.deepEqual(
      [...declaredFragmentPackages(root)].sort(),
      ['app-host', 'chart', 'comp', 'component', 'components', 'contracts', 'kernel', 'shell', 'u', 'ui'].map((name) => `@ap/${name}`).sort(),
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('declared: fragments decide the pass; a fragment naming only a look-alike package does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'ap-api-fragments-'));
  const changes = join(root, 'changes');
  mkdirSync(changes);
  const drift = new Map([['components.root.api.txt', 'after\n']]);
  const directory = mkdtempSync(join(tmpdir(), 'ap-api-declared-'));
  try {
    writeFileSync(join(directory, 'components.root.api.txt'), 'before\n');
    const cell = (text) => writeFileSync(join(changes, '1.md'), `| 다음 릴리스 (#1) | ${text} | 내용 | 없음 |\n`);
    const check = () => {
      let output = '';
      const code = checkSnapshots(drift, { directory, declared: declaredFragmentPackages(root), summaryPath: undefined, write: (text) => { output += text; } });
      return { code, output };
    };
    cell('`@ap/component`');
    const lookAlike = check();
    assert.equal(lookAlike.code, 1);
    assert.ok(lookAlike.output.includes('- @ap/components: components.root.api.txt'), lookAlike.output);
    cell('`@ap/component`, `@ap/components`');
    assert.equal(check().code, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('declared is an explicit exclusive mode', () => {
  assert.equal(parseMode(['--declared']), 'declared');
  assert.throws(() => parseMode(['--declared', '--report']), /usage/);
});

test('report is an explicit exclusive mode', () => {
  assert.equal(parseMode(['--report']), 'report');
  assert.equal(parseMode([]), 'check');
  assert.throws(() => parseMode(['--report', '--update']), /usage/);
});

import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isFixSubject, isHotspotCandidate, MIN_FIXES, parseArgs, parseLog, RECENT_TITLES, render, reportFiles, ruleDates, tally, uncited, uncovered, wrongRules } from './hotspots.mjs';

const execFileAsync = promisify(execFile);

const HOTSPOTS_CLI = fileURLToPath(new URL('./hotspots.mjs', import.meta.url));

const RS = '\x1e';

test('isFixSubject takes fix and revert subjects with any scope, not fixup or other types', () => {
  for (const subject of ['fix: a', 'fix(#3723): a (#3749)', 'fix(gen-menu)!: a', 'revert: #3388 (#3390)', 'Revert "fix(#3723): a" (#3755)', 'Fix(kernel): a']) {
    assert.equal(isFixSubject(subject), true, subject);
  }
  for (const subject of ['fixup! fix: a', 'feat(#1): fix a', 'docs: fix typo', 'refactor(fix): a', 'prefix: a']) {
    assert.equal(isFixSubject(subject), false, subject);
  }
});

test('isHotspotCandidate keeps source and CSS, drops tests, fixtures, docs and data', () => {
  for (const file of ['packages/sdk/ui/src/Button.tsx', 'menus/mars/hw-time/src/a.ts', 'packages/sdk/ui/src/styles/tokens.css']) {
    assert.equal(isHotspotCandidate(file), true, file);
  }
  for (const file of ['packages/sdk/ui/src/Button.test.tsx', 'packages/x/__fixtures__/a.css', 'README.md', 'tooling/sdk/api/kernel.root.api.txt', 'a.json']) {
    assert.equal(isHotspotCandidate(file), false, file);
  }
});

test('parseLog reads subjects and name-status lines, renames as from -> path', () => {
  const commits = parseLog(`${RS}2026-12-08T01:00:00+09:00\tfix: b\tc\n\nM\ta.ts\nR087\told.ts\tnew.ts\n${RS}2026-12-07T00:00:00Z\tfeat: c\n\nA\tc.ts\n`);
  assert.deepEqual(commits, [
    { date: '2026-12-08T01:00:00+09:00', subject: 'fix: b\tc', changes: [{ status: 'M', path: 'a.ts' }, { status: 'R087', path: 'new.ts', from: 'old.ts' }] },
    { date: '2026-12-07T00:00:00Z', subject: 'feat: c', changes: [{ status: 'A', path: 'c.ts' }] },
  ]);
});

test('tally counts fix commits per file, newest titles first, at or above the floor, sorted by count', () => {
  const fix = (n, ...files) => ({ subject: `fix: ${n}`, changes: files.map((path) => ({ status: 'M', path })) });
  const commits = [fix(4, 'a.ts', 'b.ts'), fix(3, 'a.ts'), { subject: 'feat: x', changes: [{ status: 'M', path: 'a.ts' }] }, fix(2, 'a.ts', 'b.ts'), fix(1, 'b.ts')];
  assert.deepEqual(tally(commits, { keep: () => true, minFixes: 3, titles: 2 }), [
    ['a.ts', { fixes: 3, titles: ['fix: 4', 'fix: 3'] }],
    ['b.ts', { fixes: 3, titles: ['fix: 4', 'fix: 2'] }],
  ]);
  assert.deepEqual(tally(commits, { keep: () => true, minFixes: 4 }), [], 'below the floor is not a hotspot');
  assert.deepEqual(tally(commits, { keep: (file) => file !== 'a.ts', minFixes: 3 }).map(([file]) => file), ['b.ts'], 'keep filters files');
});

test('tally moves fixes made under an old path to the renamed file, through a chain of renames', () => {
  const commits = [
    { subject: 'fix: 3', changes: [{ status: 'M', path: 'c.ts' }] },
    { subject: 'refactor: move', changes: [{ status: 'R100', path: 'c.ts', from: 'b.ts' }] },
    { subject: 'fix: 2', changes: [{ status: 'M', path: 'b.ts' }] },
    { subject: 'chore: move', changes: [{ status: 'R090', path: 'b.ts', from: 'a.ts' }] },
    { subject: 'fix: 1', changes: [{ status: 'M', path: 'a.ts' }] },
  ];
  assert.deepEqual(tally(commits, { keep: () => true, minFixes: 1 }), [['c.ts', { fixes: 3, titles: ['fix: 3', 'fix: 2', 'fix: 1'] }]]);
});

const fixOn = (n, status, file, from) => ({ subject: `fix: ${n}`, changes: [{ status, path: file, ...(from ? { from } : {}) }] });

test('tally does not give a re-created path the fixes of the file that had the name before', () => {
  const commits = [
    fixOn(5, 'M', 'x.ts'),
    fixOn(4, 'A', 'x.ts'), // the current x.ts starts here
    { subject: 'chore: drop', changes: [{ status: 'D', path: 'x.ts' }] },
    fixOn(3, 'M', 'x.ts'), fixOn(2, 'M', 'x.ts'), fixOn(1, 'M', 'x.ts'), // an older file of the same name
  ];
  assert.deepEqual(tally(commits, { keep: () => true, minFixes: 1 }), [['x.ts', { fixes: 2, titles: ['fix: 5', 'fix: 4'] }]]);
});

test('tally does not give a rename destination the fixes of an older file of that name, and maps a swap', () => {
  const reused = [
    fixOn(3, 'M', 'b.ts'),
    { subject: 'refactor: move', changes: [{ status: 'R100', path: 'b.ts', from: 'a.ts' }] },
    fixOn(2, 'M', 'a.ts'),
    fixOn(1, 'M', 'b.ts'), // the b.ts that existed before a.ts took its name
  ];
  assert.deepEqual(tally(reused, { keep: () => true, minFixes: 1 }), [['b.ts', { fixes: 2, titles: ['fix: 3', 'fix: 2'] }]]);
  const swap = [
    { subject: 'refactor: swap', changes: [{ status: 'R100', path: 'b.ts', from: 'a.ts' }, { status: 'R100', path: 'a.ts', from: 'b.ts' }] },
    fixOn(1, 'M', 'a.ts'), // today's b.ts
  ];
  assert.deepEqual(tally(swap, { keep: () => true, minFixes: 1 }), [['b.ts', { fixes: 1, titles: ['fix: 1'] }]]);
});

test('tally defaults: a hotspot needs MIN_FIXES (4) fixes and keeps RECENT_TITLES (5) titles', () => {
  assert.equal(MIN_FIXES, 4);
  assert.equal(RECENT_TITLES, 5);
  const commits = (n) => Array.from({ length: n }, (_, i) => fixOn(n - i, 'M', 'a.ts'));
  assert.deepEqual(tally(commits(3), { keep: () => true }), [], 'three fixes are below the floor');
  assert.equal(tally(commits(4), { keep: () => true })[0][1].fixes, 4, 'four fixes are a hotspot');
  const [[, entry]] = tally(commits(7), { keep: () => true });
  assert.deepEqual(entry, { fixes: 7, titles: ['fix: 7', 'fix: 6', 'fix: 5', 'fix: 4', 'fix: 3'] });
});

test('tally picks the newest titles by commit date, not walk order, and leaves later-dated commits out of the counts', () => {
  const at = (n, day, status = 'M', file = 'a.ts', from) => ({ date: `2026-11-${day}T00:00:00Z`, ...fixOn(n, status, file, from) });
  // Topological order can list an older commit of one branch before a newer one of the other.
  const commits = [at(1, '01'), at(5, '20'), at(2, '02'), at(4, '10'), at(3, '03'), at(6, '25')];
  assert.deepEqual(tally(commits, { keep: () => true, minFixes: 1, titles: 3 })[0][1].titles, ['fix: 6', 'fix: 5', 'fix: 4']);
  const skewed = [
    { date: '2026-12-09T00:00:00Z', subject: 'fix: late', changes: [{ status: 'R100', path: 'b.ts', from: 'a.ts' }] },
    at(2, '02'), at(1, '01'),
  ];
  assert.deepEqual(tally(skewed, { keep: () => true, minFixes: 1, until: '2026-12-08T00:00:00Z' }),
    [['b.ts', { fixes: 2, titles: ['fix: 2', 'fix: 1'] }]], 'a rename dated after until still carries the fixes, uncounted itself');
});

test('reportFiles finds report files in nested folders and refuses a folder it cannot read', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hotspots-'));
  try {
    mkdirSync(path.join(dir, 'wave', 'state'), { recursive: true });
    writeFileSync(path.join(dir, 'wave', 'W-1-FINAL-REPORT.md'), 'x');
    writeFileSync(path.join(dir, 'wave', 'state', 'W-2-REPORT.md'), 'x');
    writeFileSync(path.join(dir, 'wave', 'W-1-TASK.md'), 'x');
    assert.deepEqual(reportFiles(dir).map((file) => path.relative(dir, file)).sort(), ['wave/W-1-FINAL-REPORT.md', 'wave/state/W-2-REPORT.md']);
    mkdirSync(path.join(dir, 'empty'));
    assert.deepEqual(reportFiles(path.join(dir, 'empty')), [], 'an empty folder is no reports, not an error');
    assert.throws(() => reportFiles(path.join(dir, 'missing')), /cannot read report folder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reportFiles counts a slice-close report named in lower case', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hotspots-'));
  try {
    mkdirSync(path.join(dir, 'v061'));
    writeFileSync(path.join(dir, 'v061', 'rq-report.md'), 'x');
    writeFileSync(path.join(dir, 'v061', 'rq-task.md'), 'x');
    assert.deepEqual(reportFiles(dir).map((file) => path.relative(dir, file)), ['v061/rq-report.md']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render writes one file entry per line and parses back', () => {
  const files = [['a.ts', { fixes: 5, titles: ['fix: x'] }], ['b.ts', { fixes: 4, titles: [] }]];
  const text = render({ ref: 'abc', until: '2026-12-08', days: 90, minFixes: 4, files });
  assert.deepEqual(JSON.parse(text), { ref: 'abc', until: '2026-12-08', days: 90, min_fixes: 4, files: Object.fromEntries(files) });
  assert.equal(text.split('\n').filter((line) => line.startsWith('    "')).length, 2);
  assert.deepEqual(JSON.parse(render({ ref: 'abc', until: 'u', days: 1, minFixes: 4, files: [] })).files, {});
});

test('uncovered lists hotspots no rule path covers; a folder rule covers files under it only', () => {
  const files = [['pkg/a/x.ts', {}], ['pkg/ab/y.ts', {}], ['pkg/b/z.ts', {}], ['other.ts', {}]];
  const rules = [{ target: 'pkg/a' }, { target: 'pkg/b/z.ts' }];
  assert.deepEqual(uncovered(files, rules).map(([file]) => file), ['pkg/ab/y.ts', 'other.ts']);
  assert.deepEqual(uncovered([['pkg/a/x.ts', {}]], [{ target: 'pkg/a/' }]), [], 'a trailing slash still covers the folder');
  assert.deepEqual(uncovered([['pkg/a/x.ts', {}], ['pkg/c/y.ts', {}]], [{ targets: ['pkg/a/*.ts'] }, { targets: [] }]).map(([file]) => file), ['pkg/c/y.ts'], 'glob targets cover matching files and empty targets (common rules) cover none');
});

test('uncited lists rules no report names, skipping rules added after since or of unknown age', () => {
  const rules = [{ id: 'KRN-01' }, { id: 'KRN-02' }, { id: 'CHT-10' }, { id: 'CHT-11' }];
  const added = { 'KRN-01': '2026-01-01T00:00:00.000Z', 'KRN-02': '2026-01-01T00:00:00.000Z', 'CHT-10': '2026-12-01T00:00:00.000Z', 'CHT-11': null };
  const result = uncited(rules, ['[KRN-01] broke the rule', 'Rules checked, no finding: XKRN-02'], { since: '2026-11-01T00:00:00.000Z', addedAt: (rule) => added[rule.id] });
  assert.deepEqual(result, { rules: [{ id: 'KRN-02' }], tooNew: 2 });
});

test('parseArgs reads the write and report options and refuses unknown or empty ones', () => {
  assert.deepEqual(parseArgs(['--ref', 'v0.59.0', '--days', '30']), { ref: 'v0.59.0', days: 30, out: '.agents/conductor/hotspots.json', report: false, reports: [], since: null });
  assert.deepEqual(parseArgs(['--report', '--reports', 'a', '--reports', 'b', '--since', '2026-11-01']).reports, ['a', 'b']);
  assert.throws(() => parseArgs(['--days', '0']), /positive/);
  assert.throws(() => parseArgs(['--out']), /needs a value/);
  assert.throws(() => parseArgs(['--x']), /unknown/);
});

test('CLI --report keeps a moved rule original declaration date, ignores prose mentions, and reads Korean folder paths', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-cli-'));
  const git = (args, date) => execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
    },
  });
  try {
    git(['init', '-q']);
    mkdirSync(path.join(repo, '.agents/conductor'), { recursive: true });
    mkdirSync(path.join(repo, 'packages/demo'), { recursive: true });
    mkdirSync(path.join(repo, 'packages/예시'), { recursive: true });
    mkdirSync(path.join(repo, 'empty-reports'), { recursive: true });

    writeFileSync(path.join(repo, '.agents/conductor/hotspots.json'), JSON.stringify({ files: {} }));
    writeFileSync(path.join(repo, 'packages/demo/a.ts'), 'export const a = 1;\n');
    // Commit 1 (before since): declare TST-01 in AGENTS.md, and only mention TST-02 in prose.
    writeFileSync(path.join(repo, 'packages/demo/AGENTS.md'), [
      '# Demo',
      '',
      'See **TST-02** in prose before it is declared.',
      '',
      '## Invariants',
      '',
      '- **TST-01** · `packages/demo/a.ts` · keep a · check: `pnpm test`',
    ].join('\n') + '\n');
    writeFileSync(path.join(repo, 'packages/예시/rules.md'), [
      '# Korean folder rules',
      '',
      '- **TST-03** · `packages/demo/a.ts` · keep korean path · check: `pnpm test`',
    ].join('\n') + '\n');
    git(['add', '.']);
    git(['commit', '-q', '-m', 'add TST-01, prose TST-02, and Korean folder TST-03'], '2026-10-01T00:00:00Z');

    // Commit 2 (after since): move TST-01 to rules.md and declare TST-02 for the first time.
    writeFileSync(path.join(repo, 'packages/demo/AGENTS.md'), '# Demo\n');
    writeFileSync(path.join(repo, 'packages/demo/rules.md'), [
      '# Demo rules',
      '',
      '- **TST-01** · `packages/demo/a.ts` · keep a · check: `pnpm test`',
      '- **TST-02** · `packages/demo/a.ts` · newly declared · check: `pnpm test`',
    ].join('\n') + '\n');
    git(['add', '.']);
    git(['commit', '-q', '-m', 'move TST-01 and declare TST-02'], '2026-12-20T00:00:00Z');

    const out = execFileSync('node', [
      HOTSPOTS_CLI, '--report', '--since', '2026-12-01T00:00:00Z', '--reports', path.join(repo, 'empty-reports'),
    ], {
      cwd: repo,
      encoding: 'utf8',
      // A user's forced colours put escape codes into patches; the dates must not depend on them.
      env: { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'color.ui', GIT_CONFIG_VALUE_0: 'always' },
    });

    assert.match(out, /\(2 of 3;.*1 newer rule\(s\) not judged\)/, `expected TST-01 and TST-03 uncited, TST-02 too new:\n${out}`);
    assert.match(out, /- \*\*TST-01\*\* · `packages\/demo\/rules\.md:3`/);
    assert.match(out, /- \*\*TST-03\*\* · `packages\/예시\/rules\.md:3`/);
    assert.doesNotMatch(out, /- \*\*TST-02\*\*/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('wrongRules reads the IDs of the «Wrong rules» line only, short lists and Korean endings included', () => {
  const ids = (text) => [...wrongRules(text).keys()];
  assert.deepEqual(ids('Rules applied: AAA-01\nWrong rules: DCK-06의 시험 줄이 낡았다. CMP-23도.\nUpstream: BBB-02'), ['DCK-06', 'CMP-23']);
  assert.deepEqual(ids('- **Wrong rules:** COM-02·04·05 (C6), CHT-17\n  and CHT-18\n\nCOM-09 holds'), ['COM-02', 'COM-04', 'COM-05', 'CHT-17', 'CHT-18']);
  assert.deepEqual(ids('Wrong rules:\n- TST-01: old path\n- TST-02\n\n## Details\nTST-03'), ['TST-01', 'TST-02']);
  assert.deepEqual(ids('**Wrong rules:**\n\n- TST-01: old path\n\nTST-03'), ['TST-01'], 'a list after an empty line');
  assert.deepEqual(ids('Wrong rules:\n\n## Details\nTST-01 was checked'), [], 'an empty field does not reach into the next section');
  assert.deepEqual(ids('Wrong rules: none\n  (TST-02 was checked)'), []);
  assert.deepEqual(ids('Wrong rules: none\nRule proposal: TST-04'), []);
  assert.deepEqual([...wrongRules('- **Wrong rules:** TST-01 names a moved test.\n- TST-02: old path')], [['TST-01', 'TST-01 names a moved test.'], ['TST-02', 'TST-02: old path']], 'the line that names a rule is its reason');
  assert.deepEqual(ids('Wrong rules: DCK-06 at 2863–2907 and 12'), ['DCK-06'], 'a line number is no rule');
});

test('wrongRules stops at a Markdown heading directly after an empty field', () => {
  assert.deepEqual([...wrongRules('Wrong rules:\n## Details\nTST-01 was checked.').keys()], [], 'a heading directly after an empty field ends it');
  assert.deepEqual([...wrongRules('Wrong rules: TST-01: old path\n## Details\nTST-02 was checked.').keys()], ['TST-01'], 'a heading ends the field');
});

test('wrongRules reads numbered lists after an empty field without keeping the marker in the reason', () => {
  assert.deepEqual([...wrongRules('Wrong rules:\n\n1. TST-01: old path\n2) TST-02: moved')], [['TST-01', 'TST-01: old path'], ['TST-02', 'TST-02: moved']]);
});

test('CLI --report keeps a rule called wrong listed when a later commit adds a fenced code example with the same ID', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-fence-'));
  const commit = (files, date) => {
    for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); }
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', date], { cwd: repo, env });
  };
  const reports = mkdtempSync(path.join(tmpdir(), 'hotspots-fence-reports-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const active = '- **TST-01** · `packages/demo/a.ts` · keep a · check: `pnpm test`\n';
    commit({
      '.agents/conductor/hotspots.json': JSON.stringify({ files: {} }),
      'packages/demo/a.ts': 'export const a = 1;\n',
      'packages/demo/rules.md': `# Demo\n\n${active}`,
    }, '2026-12-01T00:00:00Z');
    writeFileSync(path.join(reports, 'W-1-REPORT.md'), 'Wrong rules: TST-01 points to an old check\n');
    utimesSync(path.join(reports, 'W-1-REPORT.md'), new Date('2026-12-10'), new Date('2026-12-10'));
    commit({
      'packages/demo/rules.md': `# Demo\n\n\`\`\`md\n- **TST-01** · \`packages/demo/a.ts\` · example text · check: \`pnpm test\`\n\`\`\`\n\n${active}`,
    }, '2026-12-20T00:00:00Z');
    const out = execFileSync('node', [HOTSPOTS_CLI, '--report', '--since', '2026-11-01', '--reports', reports], { cwd: repo, encoding: 'utf8' });
    const list = out.split('## Rules a review called wrong')[1];
    assert.match(list, /\(1\)[^]*- \*\*TST-01\*\* · `packages\/demo\/rules\.md:7` · `W-1-REPORT\.md` · TST-01 points to an old check\n/);
  } finally {
    for (const dir of [repo, reports]) rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --report cuts a long wrong-rule reason at a Unicode code point boundary', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-utf-'));
  const commit = (files, date) => {
    for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); }
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', date], { cwd: repo, env });
  };
  const reports = mkdtempSync(path.join(tmpdir(), 'hotspots-utf-reports-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    commit({
      '.agents/conductor/hotspots.json': JSON.stringify({ files: {} }),
      'packages/demo/a.ts': 'export const a = 1;\n',
      'packages/demo/rules.md': '# Demo\n\n- **TST-01** · `packages/demo/a.ts` · keep a · check: `pnpm test`\n',
    }, '2026-12-01T00:00:00Z');
    writeFileSync(path.join(reports, 'W-1-REPORT.md'), `Wrong rules: TST-01 ${'a'.repeat(192)}😀 extra\n`);
    utimesSync(path.join(reports, 'W-1-REPORT.md'), new Date('2026-12-10'), new Date('2026-12-10'));
    const out = execFileSync('node', [HOTSPOTS_CLI, '--report', '--since', '2026-11-01', '--reports', reports], { cwd: repo, encoding: 'utf8' });
    const list = out.split('## Rules a review called wrong')[1];
    assert.equal(list.isWellFormed(), true, 'output must not contain unpaired surrogates');
    assert.match(list, new RegExp(`- \\*\\*TST-01\\*\\* · \`packages/demo/rules\\.md:3\` · \`W-1-REPORT\\.md\` · TST-01 a{192}😀…\\n`));
  } finally {
    for (const dir of [repo, reports]) rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --report lists a rule a review called wrong until its text changes, not when it only moves', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-wrong-'));
  const commit = (files, date) => {
    for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); }
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', date], { cwd: repo, env });
  };
  const rule = (id, text) => `- **${id}** · \`packages/demo/a.ts\` · ${text} · check: \`pnpm test\`\n`;
  const reports = mkdtempSync(path.join(tmpdir(), 'hotspots-wrong-reports-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    commit({
      '.agents/conductor/hotspots.json': JSON.stringify({ files: {} }), 'packages/demo/a.ts': 'export const a = 1;\n',
      'packages/demo/rules.md': `# Demo\n\n${rule('TST-01', 'moved later')}${rule('TST-02', 'corrected later')}${rule('TST-03', 'fine')}`,
    }, '2026-12-01T00:00:00Z');
    writeFileSync(path.join(reports, 'W-1-REPORT.md'), 'Wrong rules: TST-01, TST-02 and TST-99 name an old test\n');
    utimesSync(path.join(reports, 'W-1-REPORT.md'), new Date('2026-12-10'), new Date('2026-12-10'));
    commit({
      'packages/demo/rules.md': `# Demo\n\n${rule('TST-02', 'corrected')}${rule('TST-03', 'fine')}`,
      'packages/demo/AGENTS.md': `# Demo\n\n## Invariants\n\n${rule('TST-01', 'moved later')}`,
    }, '2026-12-20T00:00:00Z');
    const list = () => execFileSync('node', [HOTSPOTS_CLI, '--report', '--since', '2026-11-01', '--reports', reports], { cwd: repo, encoding: 'utf8' }).split('## Rules a review called wrong')[1];
    assert.match(list(), /\(1\)[^]*- \*\*TST-01\*\* · `packages\/demo\/AGENTS\.md:5` · `W-1-REPORT\.md` · TST-01, TST-02 and TST-99 name an old test\n/);
    assert.doesNotMatch(list(), /\*\*TST-(?:02|03|99)\*\*/, 'corrected, never called wrong, and deleted rules are not listed');
    // Called wrong again after the correction.
    writeFileSync(path.join(reports, 'W-2-REPORT.md'), `Wrong rules: TST-02 ${'x'.repeat(300)}\n`);
    utimesSync(path.join(reports, 'W-2-REPORT.md'), new Date('2026-12-25'), new Date('2026-12-25'));
    assert.match(list(), /\(2\)[^]*- \*\*TST-02\*\* · `packages\/demo\/rules\.md:3` · `W-2-REPORT\.md` · TST-02 x{193}…\n/);
  } finally {
    for (const dir of [repo, reports]) rmSync(dir, { recursive: true, force: true });
  }
});

test('ruleDates follows the text in force: not a correction a merge left out, but one written in the merge', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-merge-'));
  const git = (args, date = '2026-12-01T00:00:00Z') => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args],
    { cwd: repo, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  const save = (one, two) => writeFileSync(path.join(repo, 'rules.md'), ['TST-01', 'TST-02'].map((id, i) => `- **${id}** · \`a.ts\` · ${[one, two][i]} · check: \`pnpm test\`\n`).join(''));
  try {
    git(['init', '-q', '-b', 'main']);
    save('kept', 'first'); git(['add', '-A']); git(['commit', '-qm', 'base']);
    git(['checkout', '-qb', 'side']); save('left out', 'side'); git(['commit', '-qam', 'side'], '2026-12-10T00:00:00Z');
    git(['checkout', '-q', 'main']); git(['commit', '-q', '--allow-empty', '-m', 'main'], '2026-12-11T00:00:00Z');
    git(['merge', '-q', '--no-commit', '--no-ff', 'side']); save('kept', 'written in the merge'); git(['commit', '-qam', 'merge'], '2026-12-15T00:00:00Z');
    const dates = ruleDates(repo);
    assert.equal(dates.get('TST-01').changed, '2026-12-01T00:00:00.000Z');
    assert.equal(dates.get('TST-02').changed, '2026-12-15T00:00:00.000Z');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the list names its commit date in UTC, so a commit in another time zone keeps the order', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-until-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    mkdirSync(path.join(repo, '.agents', 'conductor'), { recursive: true });
    const untilAfter = (date) => {
      const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', date], { cwd: repo, env });
      execFileSync('node', [HOTSPOTS_CLI], { cwd: repo, stdio: 'pipe' });
      return JSON.parse(readFileSync(path.join(repo, '.agents/conductor/hotspots.json'), 'utf8')).until;
    };
    // 15 minutes apart; the local dates run backwards.
    assert.equal(untilAfter('2026-12-20T00:05:00+09:00'), '2026-12-19');
    assert.equal(untilAfter('2026-12-19T08:20:00-07:00'), '2026-12-19');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('the report window starts at the second newest minor release, not at a patch or a prerelease', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-tags-'));
  const release = (tag, date) => {
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, env });
    git(['commit', '-q', '--allow-empty', '-m', tag]);
    git(['tag', tag]);
  };
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    mkdirSync(path.join(repo, '.agents', 'conductor'), { recursive: true });
    mkdirSync(path.join(repo, 'reports'));
    writeFileSync(path.join(repo, '.agents/conductor/hotspots.json'), render({ ref: 'abc', until: 'u', days: 1, minFixes: 4, files: [] }));
    release('v0.8.0', '2026-12-10T00:00:00Z');
    release('v0.9.0-rc.0', '2026-12-19T00:00:00Z');
    release('v0.9.0', '2026-12-20T00:00:00Z');
    release('v0.9.10', '2026-12-21T00:00:00Z');
    release('v0.9.11', '2026-12-21T01:00:00Z');
    const out = execFileSync('node', [HOTSPOTS_CLI, '--report', '--reports', path.join(repo, 'reports')], { cwd: repo, encoding: 'utf8' });
    assert.match(out, /cited since 2026-12-10 /, out);
    execFileSync('git', ['tag', '-d', 'v0.8.0'], { cwd: repo });
    assert.throws(() => execFileSync('node', [HOTSPOTS_CLI, '--report', '--reports', path.join(repo, 'reports')], { cwd: repo, encoding: 'utf8', stdio: 'pipe' }),
      /no --since and fewer than two vX\.Y\.0 tags/, 'one release and a prerelease are not two releases');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('CLI --out and --report ignore caller Git configuration and GIT_* environment variables', { concurrency: 4 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hotspots-gitconfig-'));
  const repo = path.join(dir, 'repo');
  const key = path.join(dir, 'signing_key');
  const reports = path.join(dir, 'reports');
  const cleanEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const git = (args, date) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd: repo,
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...cleanEnv, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
  });
  const writeFiles = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
  };
  const body = (label, version) => Array.from({ length: 12 }, (_, i) => `export const ${label}_${i} = ${i === 0 ? version : i};\n`).join('');
  try {
    let signed = true;
    try {
      execFileSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-f', key], { stdio: 'pipe' });
    } catch (error) {
      if (error.code === 'ENOENT') signed = false;
      else throw error;
    }
    const commitArgs = (message) => (signed
      ? ['-c', 'gpg.format=ssh', '-c', `user.signingkey=${key}`, 'commit', '-q', '-S', '-m', message]
      : ['commit', '-q', '-m', message]);
    mkdirSync(path.join(repo, '.agents/conductor'), { recursive: true });
    mkdirSync(reports, { recursive: true });
    git(['init', '-q']);

    // Signed root commit declaring a rule and initial source files, tagged as the older minor release.
    writeFiles({
      'packages/demo/a.ts': body('a', 0),
      'packages/demo/b.ts': body('b', 0),
      'packages/demo/rules.md': '# Demo\n\n- **TST-01** · `packages/demo/rules.md` · root rule · check: `pnpm test`\n',
    });
    git(['add', '-A']);
    git(commitArgs('chore: signed root'), '2026-10-01T00:00:00Z');
    git(['tag', 'v0.1.0']);

    // Three Korean-titled fix commits on a.ts before it is renamed.
    for (let i = 1; i <= 3; i++) {
      writeFiles({ 'packages/demo/a.ts': body('a', i) });
      git(['add', '-A']);
      git(['commit', '-q', '-m', `fix: 한글 수정 제목 ${i}`], `2026-12-0${i}T00:00:00Z`);
    }

    // Two inexact renames in one commit so diff.renameLimit=1 skips inexact rename detection.
    rmSync(path.join(repo, 'packages/demo/a.ts'));
    rmSync(path.join(repo, 'packages/demo/b.ts'));
    writeFiles({
      'packages/demo/a-renamed.ts': body('a', 100),
      'packages/demo/b-renamed.ts': body('b', 100),
    });
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'refactor: rename two source files with edits'], '2026-12-10T00:00:00Z');

    // Signed fourth fix commit (HEAD) on the renamed file, tagged as the newer minor release.
    writeFiles({ 'packages/demo/a-renamed.ts': body('a', 101) });
    git(['add', '-A']);
    git(commitArgs('fix: 이름 바꾼 뒤 한글 수정'), '2026-12-15T00:00:00Z');
    git(['tag', 'v0.2.0']);

    const headSha = git(['rev-parse', 'HEAD']).trim();
    const shaFile = path.join(dir, 'head-sha');
    writeFileSync(shaFile, `${headSha}\n`);

    const run = async (env, tag) => {
      const outFile = path.join(dir, `hotspots-${tag}.json`);
      await execFileAsync('node', [HOTSPOTS_CLI, '--out', outFile], { cwd: repo, env });
      const { stdout: reportOut } = await execFileAsync('node', [
        HOTSPOTS_CLI, '--report', '--out', outFile, '--reports', reports,
      ], { cwd: repo, env, encoding: 'buffer' });
      return { json: readFileSync(outFile), report: reportOut };
    };

    const baseline = await run(cleanEnv, 'baseline');
    const baselineData = JSON.parse(baseline.json.toString('utf8'));
    assert.equal(baselineData.files['packages/demo/a-renamed.ts']?.fixes, 4, 'baseline must follow the inexact rename');
    assert.match(baseline.report.toString('utf8'), /- \*\*TST-01\*\* · `packages\/demo\/rules\.md:3`/, 'baseline must keep root-commit rule');

    const entries = [
      ['log.showSignature', 'true'],
      ['log.showRoot', 'false'],
      ['diff.orderFile', 'missing'],
      ['color.ui', 'always'],
      ['i18n.logOutputEncoding', 'UTF-16'],
      ['diff.renameLimit', '1'],
    ];
    const cases = [
      ...entries.map(([k, v]) => ({ name: `${k}=${v}`, settings: [[k, v]], requiresSignature: k === 'log.showSignature' })),
      { name: 'all settings combined', settings: entries, requiresSignature: false },
    ];
    const channels = [
      ['GIT_CONFIG_GLOBAL', (settings, idx) => {
        const cfg = path.join(dir, `gitconfig-${idx}`);
        const text = settings.map(([k, v]) => {
          const dot = k.indexOf('.');
          return `[${k.slice(0, dot)}]\n\t${k.slice(dot + 1)} = ${v}\n`;
        }).join('');
        writeFileSync(cfg, text);
        return { ...cleanEnv, GIT_CONFIG_GLOBAL: cfg };
      }],
      ['GIT_CONFIG_COUNT', (settings) => {
        const env = { ...cleanEnv, GIT_CONFIG_COUNT: String(settings.length) };
        settings.forEach(([k, v], i) => {
          env[`GIT_CONFIG_KEY_${i}`] = k;
          env[`GIT_CONFIG_VALUE_${i}`] = v;
        });
        return env;
      }],
    ];

    let idx = 0;
    const rows = [
      ...channels.flatMap(([channel, makeEnv]) =>
        cases.map(({ name, settings, requiresSignature }) => ({
          label: `${channel}: ${name}`,
          env: makeEnv(settings, idx++),
          skip: Boolean(requiresSignature && !signed),
        })),
      ),
      { label: 'GIT_* env: GIT_SHALLOW_FILE', env: { ...cleanEnv, GIT_SHALLOW_FILE: shaFile }, skip: false },
      { label: 'GIT_* env: GIT_GRAFT_FILE', env: { ...cleanEnv, GIT_GRAFT_FILE: shaFile }, skip: false },
      { label: 'GIT_* env: GIT_INDEX_FILE', env: { ...cleanEnv, GIT_INDEX_FILE: path.join(dir, 'missing-index') }, skip: false },
    ];
    await Promise.all(rows.map(({ label, env, skip }, i) =>
      t.test(label, { skip: skip ? 'ssh-keygen is not installed' : false }, async () => {
        const actual = await run(env, `row-${i}`);
        assert.deepEqual(actual.json, baseline.json, `--out bytes differ under ${label}`);
        assert.deepEqual(actual.report, baseline.report, `--report bytes differ under ${label}`);
      }),
    ));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ruleDates keeps the first-parent added date even when a later commit has an earlier clock', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hotspots-clock-'));
  const commit = (files, date) => {
    for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); writeFileSync(path.join(repo, file), text); }
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    execFileSync('git', ['add', '-A'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', date], { cwd: repo, env });
  };
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const rule = '- **TST-01** · `packages/demo/a.ts` · keep a · check: `pnpm test`\n';
    commit({ 'packages/demo/rules.md': `# Demo\n\n${rule}` }, '2026-12-20T00:00:00Z');
    commit({ 'packages/demo/rules.md': `# Demo\n\nExtra prose.\n\n${rule}` }, '2026-12-10T00:00:00Z');
    const dates = ruleDates(repo);
    assert.equal(dates.get('TST-01').added, '2026-12-20T00:00:00.000Z');
    assert.equal(dates.get('TST-01').changed, '2026-12-20T00:00:00.000Z');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

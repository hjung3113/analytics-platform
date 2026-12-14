import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const LINK_CHECKER = new URL('./check-doc-links.mjs', import.meta.url).pathname;
const LIMIT = 20 * 1024;
const atLimit = 'x'.repeat(LIMIT);

/** A throwaway git repository holding the given repo-relative files (name → text). */
function repository(files) {
  const dir = mkdtempSync(join(tmpdir(), 'doc-links-size-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', '-A'], { cwd: dir });
  return dir;
}

function check(dir) {
  return spawnSync(process.execPath, [LINK_CHECKER, '--root', dir, '--no-default-excludes'], { encoding: 'utf8' });
}

const overLimit = /docs\/contract\/kernel\.md → 20482 bytes {2}\[over the 20480-byte limit for docs\/contract\/\]/;

test('a Markdown file under docs/contract over 20 KB fails the doc link check, index files included', () => {
  const dir = repository({
    'docs/contract/kernel.md': `${atLimit}\ny`,
    'docs/contract/kernel/04-platform-kernel-responsibilities.md': `${atLimit}y`,
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, overLimit);
    assert.match(run.stdout, /docs\/contract\/kernel\/04-platform-kernel-responsibilities\.md → 20481 bytes {2}\[over the 20480-byte limit for docs\/contract\/\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a contract file of exactly 20 KB and an oversized Markdown file outside docs/contract pass', () => {
  // 20 full lines with their LF (20,200 bytes) and one last line of 460 ASCII characters: exactly the limit, so an exclusive limit fails it.
  const atFileLimit = `${`${atLineLimit}\n`.repeat(20)}${'x'.repeat(460)}`;
  assert.equal(Buffer.byteLength(atFileLimit), LIMIT);
  const dir = repository({
    'docs/contract/kernel.md': atFileLimit,
    'docs/guides/big.md': `${atLimit}y`,
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a non-Markdown file under docs/contract over 20 KB fails the doc link check too', () => {
  const dir = repository({
    'docs/contract/kernel.md': '# Kernel',
    'docs/contract/kernel/diagram.svg': `<svg>${atLimit}y</svg>`,
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /docs\/contract\/kernel\/diagram\.svg → \d+ bytes {2}\[over the 20480-byte limit for docs\/contract\/\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a § file under docs/contract that its index does not link fails the doc link check', () => {
  const dir = repository({
    'docs/contract/kernel.md': '# Kernel\n| §4 | Scope | [04-scope.md](kernel/04-scope.md#anchor) |\n',
    'docs/contract/kernel/04-scope.md': '<a id="anchor"></a>\n### 4 Scope',
    'docs/contract/kernel/05-orphan.md': '### 5 Orphan',
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /docs\/contract\/kernel\.md → docs\/contract\/kernel\/05-orphan\.md {2}\[not listed in docs\/contract\/kernel\.md\]/);
    assert.doesNotMatch(run.stdout, /04-scope/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const CONTRACT_LINE = 1000; // the checker's line limit for docs/contract
const atLineLimit = 'x'.repeat(CONTRACT_LINE);
const lineLimit = /docs\/contract\/kernel\.md:2 → line 2 \(1001 characters\) {2}\[over the 1000-character limit for docs\/contract\/\]/;
const bodyDate = /docs\/contract\/kernel\.md:2 → 2026-10-04 {2}\[calendar date in body text of a docs\/contract\/ file\]/;

test('a line over 1000 characters in a Markdown file under docs/contract fails the doc link check', () => {
  const dir = repository({
    'docs/contract/kernel.md': `# Kernel\n${atLineLimit}y\n`,
    'docs/guides/long-line.md': `${atLineLimit}y\n`,
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, lineLimit);
    assert.doesNotMatch(run.stdout, /guides\/long-line\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a line of exactly 1000 characters in a contract file passes, with LF and with CRLF; 1001 fails with CRLF too', () => {
  // The cap counts a physical line without its line ending, so a CRLF line of exactly the limit is not 1001 characters.
  for (const [text, status, pattern] of [
    [`# Kernel\n${atLineLimit}\n`, 0, null],
    [`# Kernel\r\n${atLineLimit}\r\n`, 0, null],
    [`# Kernel\r\n${atLineLimit}y\r\n`, 1, lineLimit],
  ]) {
    const dir = repository({ 'docs/contract/kernel.md': text });
    try {
      const run = check(dir);
      assert.equal(run.status, status, run.stdout + run.stderr);
      if (pattern) assert.match(run.stdout, pattern);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('a calendar date that stands alone as a word in a contract file fails the doc link check, wherever it is written', () => {
  // Prose, a link label, a link label wrapped across lines, a link title, a reference title, an HTML title, inline code, a fence inside a
  // blockquote (the fence tracker sees top-level fences only) and attribute-like prose: none of these is a name.
  const dir = repository({
    'docs/contract/kernel.md': [
      '# Kernel',
      'Decided 2026-10-04 by the owner.',
      '[Wireframe 2026-10-04](../design/app-shell.md)',
      '[Wireframe',
      '2026-10-04](../design/app-shell.md)',
      '[Shell](../design/app-shell.md "Decided 2026-10-04")',
      '[shell]: ../design/app-shell.md "Decided 2026-10-04"',
      '<a href="../design/app-shell.md" title="2026-10-04">Shell</a>',
      'The key is `from=2026-10-04`.',
      '> ~~~text',
      '> captured 2026-10-04',
      '> ~~~',
      "Set href = '2026-10-04' here.",
    ].join('\n'),
    'docs/design/app-shell.md': '### Shell\n',
    'docs/guides/dated.md': 'Captured 2026-10-04.\n',
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, bodyDate);
    for (const line of [2, 3, 5, 6, 7, 8, 9, 11, 13]) assert.match(run.stdout, new RegExp(`docs\\/contract\\/kernel\\.md:${line} → 2026-10-04 {2}\\[calendar date in body text of a docs\\/contract\\/ file\\]`));
    assert.equal(run.stdout.match(/calendar date in body text/g)?.length, 9);
    assert.doesNotMatch(run.stdout, /guides\/dated\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a calendar date that is part of a name, or inside a top-level fenced block, passes the doc link check', () => {
  const dir = repository({
    'docs/contract/kernel.md': [
      '# Kernel',
      '[Wireframe](../design/app-shell.md#wireframe-decided-2026-10-04)',
      '<a id="shell-decided-2026-10-04"></a>',
      'Captured in `docs/design/2026-10-04-plan.md`.',
      'See docs/design/2026-10-04-plan.md and 2026-10-04-plan.md.',
      '[Plan](../design/2026-10-04-plan.md)',
      '```text',
      'captured 2026-10-04',
      '```',
    ].join('\n'),
    'docs/design/app-shell.md': '### Wireframe (Decided 2026-10-04)\n',
    'docs/design/2026-10-04-plan.md': '# Plan\n',
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checks a named design rule anchor inside a table row in another folder', () => {
  const guide = 'packages/sdk/components/src/chart/DESIGN.md';
  const repo = repository({
    'DESIGN.md': `[Rule](${guide}#rule-missing-value)\n`,
    [guide]: '| Token | Role |\n| --- | --- |\n| Missing | Hatch <a name="rule-missing-value"></a><!-- cite: Hatch --> |\n',
  });
  try {
    const pass = check(repo);
    assert.equal(pass.status, 0, pass.stdout + pass.stderr);
    writeFileSync(join(repo, 'DESIGN.md'), `[Rule](${guide}#rule-removed)\n`);
    const fail = check(repo);
    assert.equal(fail.status, 1, fail.stdout + fail.stderr);
    assert.match(fail.stdout, /#rule-removed.*anchor not found/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

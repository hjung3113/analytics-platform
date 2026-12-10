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

test('a line of exactly 1000 characters in a contract file passes', () => {
  const dir = repository({ 'docs/contract/kernel.md': `# Kernel\n${atLineLimit}\n` });
  try {
    const run = check(dir);
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a calendar date in the body text of a contract file fails the doc link check', () => {
  const dir = repository({
    'docs/contract/kernel.md': '# Kernel\nDecided 2026-10-04 by the owner.\n',
    'docs/guides/dated.md': 'Captured 2026-10-04.\n',
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, bodyDate);
    assert.doesNotMatch(run.stdout, /guides\/dated\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a calendar date inside code or a link destination of a contract file passes', () => {
  const dir = repository({
    'docs/contract/kernel.md': [
      '# Kernel',
      'The key is `from=2026-10-04`.',
      '```text',
      'captured 2026-10-04',
      '```',
      '[Wireframe](../design/app-shell.md#4-wireframe-decided-2026-10-04 "Decided")',
      '[Shell][shell]',
      '[shell]: ../design/app-shell.md#shell-decided-2026-10-04 "Decided"',
      "<a href = '../design/app-shell.md#nested-decided-2026-10-04'>중첩</a>",
      '> 예시:',
      '> ```html',
      '> captured 2026-10-04',
      '> ````',
      '> 인용 본문',
      'The key is `from=',
      '2026-10-04`.',
    ].join('\n'),
    'docs/design/app-shell.md': '### 4. Wireframe (Decided 2026-10-04)\n\n### Shell (Decided 2026-10-04)\n\n### Nested (Decided 2026-10-04)\n',
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a calendar date in visible text, a link label or a link title of a contract file fails, also after an unclosed backtick; attribute-like prose is a broken link', () => {
  const dir = repository({
    'docs/contract/kernel.md': [
      '# Kernel',
      'Set href="2026-10-04" here.',
      '[Wireframe 2026-10-04](../design/app-shell.md)',
      '[Shell](../design/app-shell.md "Decided 2026-10-04")',
      '[shell]: ../design/app-shell.md "Decided 2026-10-04"',
      '<a href="../design/app-shell.md" title="2026-10-04">Shell</a>',
      'An unmatched ` tick.',
      '',
      'Decided 2026-10-04 after a blank line.',
      '',
      'A closed `tick` later.',
    ].join('\n'),
    'docs/design/app-shell.md': '### Shell\n',
  });
  try {
    const run = check(dir);
    assert.equal(run.status, 1, run.stdout + run.stderr);
    for (const line of [3, 4, 5, 6, 9]) assert.match(run.stdout, new RegExp(`docs\\/contract\\/kernel\\.md:${line} → 2026-10-04 `));
    assert.equal(run.stdout.match(/calendar date in body text/g)?.length, 5);
    // Attribute-like prose is a link by the checker's grammar, so the link check reports it instead of the date check.
    assert.match(run.stdout, /docs\/contract\/kernel\.md:2 → 2026-10-04 {2}\[file not found\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

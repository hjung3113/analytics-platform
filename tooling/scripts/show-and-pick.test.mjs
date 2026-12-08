import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { STAGES } from '../menu-spec/menu-spec-status.mjs';
import { choiceFileName, render, resultText, textTable } from './show-and-pick.mjs';

const examples = fileURLToPath(new URL('../../.agents/skills/menu-show-and-pick/examples/', import.meta.url));
// A 1×1 PNG: enough to prove the bytes are read and inlined.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const dir = mkdtempSync(join(tmpdir(), 'show-and-pick-'));
writeFileSync(join(dir, 'a.png'), PNG);

const base = { stage: 4, step: 'screen', decision: 'S1', title: '화면 구조', question: '어느 안으로 갈까?', recommended: 'a' };
// HTML attributes (not `a.href=` in the script) and CSS url(): everything the page would fetch.
const loads = (html) => [...html.matchAll(/(?<![.\w])(?:src|href)\s*=\s*["']?\s*([^"'\s>]+)/gi)].map((m) => m[1]).concat([...html.matchAll(/\burl\(\s*["']?([^"')]+)/g)].map((m) => m[1]));

test('options template renders one radio row per option with pros, cons, effect and the recommendation', () => {
  const html = render({ ...base, template: 'options', options: [
    { id: 'a', label: '한 화면', pros: ['연결 유지'], cons: ['밀도'], effect: '4단계 배치 하나' },
    { id: 'b', label: '탭 나눔', pros: ['단순'], cons: ['선택 끊김'], effect: '탭마다 배치' },
  ] }, { baseDir: dir });
  assert.equal(html.match(/type="radio" name="pick"/g).length, 2);
  for (const text of ['연결 유지', '선택 끊김', '4단계 배치 하나', '추천']) assert.ok(html.includes(text), text);
});

test('panels template renders a card per candidate with its SDK piece and switches to checkboxes when multi', () => {
  const html = render({ ...base, template: 'panels', multi: true, recommended: 'p1', options: [
    { id: 'p1', label: '추이', piece: 'ChartFrame', image: 'a.png' },
    { id: 'p2', label: '목록', piece: 'PlatformDataTable' },
  ] }, { baseDir: dir });
  assert.equal(html.match(/type="checkbox" name="pick"/g).length, 2);
  assert.ok(html.includes('PlatformDataTable'));
});

test('layout template draws one SVG sketch per depth with a rect per box', () => {
  const html = render({ ...base, template: 'layout', options: [
    { id: 'a', label: '한 배치', depths: [
      { name: '설비', boxes: [{ label: '필터', x: 0, y: 0, w: 12, h: 1 }, { label: '표', x: 0, y: 1, w: 12, h: 3 }] },
      { name: '모듈', boxes: [{ label: '차트', x: 0, y: 0, w: 6, h: 2 }] },
    ] },
  ] }, { baseDir: dir });
  assert.equal(html.match(/<svg /g).length, 2);
  assert.equal(html.match(/<rect /g).length, 3);
  for (const text of ['설비', '모듈', '필터', '차트']) assert.ok(html.includes(text), text);
});

test('captures template inlines each local image as a data URI', () => {
  const html = render({ ...base, template: 'captures', options: [{ id: 'a', label: '전', image: 'a.png' }, { id: 'b', label: '후', image: 'a.png' }] }, { baseDir: dir });
  const uri = `data:image/png;base64,${PNG.toString('base64')}`;
  assert.equal(html.split(uri).length - 1, 2);
});

test('an image that is a URL or a missing file is refused, not linked', () => {
  const remote = { ...base, template: 'captures', options: [{ id: 'a', label: '전', image: 'https://example.com/a.png' }] };
  assert.throws(() => render(remote, { baseDir: dir }), /local file/);
  const missing = { ...base, template: 'captures', options: [{ id: 'a', label: '전', image: 'nope.png' }] };
  assert.throws(() => render(missing, { baseDir: dir }), /nope\.png/);
});

test('an unknown template or a step outside [a-z0-9-] is refused', () => {
  assert.throws(() => render({ ...base, template: 'grid', options: [] }), /template/);
  assert.throws(() => render({ ...base, step: '../x', template: 'options', options: [{ id: 'a', label: 'a' }] }), /step/);
});

test('every example renders with no external load: each src, href and url() is a data URI or a fragment', () => {
  const files = readdirSync(examples).filter((f) => f.endsWith('.json'));
  assert.deepEqual(files.map((f) => JSON.parse(readFileSync(join(examples, f), 'utf8')).template).sort(), ['captures', 'layout', 'options', 'panels']);
  for (const file of files) {
    const html = render(JSON.parse(readFileSync(join(examples, file), 'utf8')), { baseDir: examples });
    const external = loads(html).filter((v) => !/^(?:data:|#)/.test(v));
    assert.deepEqual(external, [], file);
    assert.doesNotMatch(html, /<link\b|@import|<script\b[^>]*\bsrc\b/i, file);
  }
});

test('user text is escaped, and the embedded data cannot close the script', () => {
  const html = render({ ...base, template: 'options', title: '<b>x</b></script>', options: [{ id: 'a', label: '<img src=http://x>' }] });
  assert.doesNotMatch(html, /<img src=http/);
  assert.equal(html.match(/<\/script>/g).length, 1);
});

test('resultText gives a Korean sentence and a fenced JSON block of exactly decision, picked, notes', () => {
  const meta = { decision: 'S1', title: '화면 구조', labels: { a: '한 화면', b: '탭' } };
  const single = resultText(meta, 'a', '');
  assert.match(single, /^S1 화면 구조: «한 화면» 선택\.\n메모: 없음\n/);
  const block = (text) => JSON.parse(/```json\n(.*)\n```$/s.exec(text)[1]);
  assert.deepEqual(block(single), { decision: 'S1', picked: 'a', notes: '' });
  assert.deepEqual(Object.keys(block(single)), ['decision', 'picked', 'notes']);
  const multi = resultText(meta, ['a', 'b'], '둘 다');
  assert.match(multi, /«한 화면», «탭» 선택\.\n메모: 둘 다/);
  assert.deepEqual(block(multi), { decision: 'S1', picked: ['a', 'b'], notes: '둘 다' });
});

test('the page embeds resultText itself, the copy fallback textarea and the save name', () => {
  const html = render({ ...base, template: 'options', options: [{ id: 'a', label: 'a' }] });
  assert.ok(html.includes(resultText.toString()));
  assert.match(html, /결과 복사/);
  assert.match(html, /JSON 저장/);
  assert.match(html, /<textarea id="fallback"/);
  assert.ok(html.includes(JSON.stringify(choiceFileName(base))));
  assert.equal(choiceFileName(base), '04-screen.choice.json');
});

test('textTable lists every option for the chat fallback, recommendation marked', () => {
  const table = textTable({ ...base, template: 'options', options: [{ id: 'a', label: '한 화면', summary: '연결' }, { id: 'b', label: '탭' }] });
  assert.match(table, /\| a \| 한 화면 \(추천\) \| 연결 \|/);
  assert.match(table, /\| b \| 탭 \|  \|/);
});

const one = [{ id: 'a', label: '한 화면' }, { id: 'b', label: '탭' }];
const layoutWith = (boxes) => ({ ...base, template: 'layout', options: [{ id: 'a', label: '배치', depths: [{ name: '설비', boxes }] }] });

test('the page fits a phone and follows dark mode: no fixed min-width, tables scroll inside a wrapper, dark tokens on :root', () => {
  const html = render({ ...base, template: 'options', options: one });
  // Only the table may hold a fixed width, and it scrolls inside .scroll; nothing else may widen the page.
  assert.doesNotMatch(html.replace('.scroll table{min-width:720px}', ''), /min-width:\s*[1-9]\d*px/);
  assert.match(html, /<div class="scroll"><table>/);
  assert.match(html, /\.scroll\{overflow-x:auto\}/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)\{:root:not\(\[data-theme=light\]\)\{[^}]*--bg:#0d1117/);
  assert.match(html, /:root\[data-theme=dark\]\{[^}]*--bg:#0d1117/);
});

test('no option is preselected, not even the recommended one', () => {
  for (const multi of [false, true]) {
    const html = render({ ...base, multi, template: 'options', options: one });
    assert.equal(html.match(/<input /g).length, 2);
    assert.doesNotMatch(html, /<input[^>]*\bchecked\b/, `multi=${multi}`);
  }
});

test('an id or label containing a double quote stays inside its attribute', () => {
  const html = render({ ...base, recommended: undefined, template: 'captures', options: [{ id: 'a"b', label: 'x" onerror="y', image: 'a.png' }] }, { baseDir: dir });
  assert.match(html, /value="a&quot;b"/);
  assert.match(html, /alt="x&quot; onerror=&quot;y"/);
  assert.doesNotMatch(html, /onerror="y/);
});

test('the options sit in a fieldset whose legend is the question; the fallback textarea has a label', () => {
  const html = render({ ...base, template: 'options', options: one });
  assert.match(html, /<fieldset><legend class="q">어느 안으로 갈까\?<\/legend><div class="scroll"><table>.*<\/table><\/div><\/fieldset>/s);
  assert.match(html, /<textarea id="fallback"[^>]*aria-label="[^"]+"/);
});

test('refuses a recommended id that is not an option, duplicate or non-string ids, and a missing or invalid stage', () => {
  const ok = { ...base, template: 'options', options: one };
  assert.throws(() => render({ ...ok, recommended: 'z' }), /recommended z is not an option id/);
  assert.throws(() => render({ ...ok, options: [{ id: 'a', label: '1' }, { id: 'a', label: '2' }] }), /duplicate id a/);
  assert.throws(() => render({ ...ok, recommended: undefined, options: [{ id: 1, label: '1' }] }), /id must be a non-empty string/);
  assert.throws(() => render({ ...ok, options: [{ label: '1' }] }), /id must be a non-empty string/);
  for (const stage of [undefined, -1, 1.5, '4']) assert.throws(() => render({ ...ok, stage }), /stage must be a non-negative integer/, String(stage));
});

test('layout boxes are integers on the 12-column grid, and depths and boxes must be arrays', () => {
  assert.doesNotThrow(() => render(layoutWith([{ label: '꽉', x: 0, y: 0, w: 12, h: 1 }, { label: '끝', x: 11, y: 1, w: 1, h: 1 }])));
  const bad = [
    { label: 'x<0', x: -1, y: 0, w: 2, h: 1 },
    { label: 'w<1', x: 0, y: 0, w: 0, h: 1 },
    { label: 'x+w>12', x: 6, y: 0, w: 7, h: 1 },
    { label: 'y<0', x: 0, y: -1, w: 2, h: 1 },
    { label: 'h<1', x: 0, y: 0, w: 2, h: 0 },
    { label: 'float', x: 0.5, y: 0, w: 2, h: 1 },
    { label: 'string', x: '0', y: 0, w: 2, h: 1 },
  ];
  for (const box of bad) assert.throws(() => render(layoutWith([box])), /x, y, w, h must be integers/, box.label);
  assert.throws(() => render({ ...base, template: 'layout', options: [{ id: 'a', label: '배치', depths: [{ name: '설비', boxes: {} }] }] }), /depth 설비: boxes must be an array/);
  assert.throws(() => render({ ...base, template: 'layout', options: [{ id: 'a', label: '배치' }] }), /option a: depths must be an array/);
});

test('--out with no value is a clear error', () => {
  const script = fileURLToPath(new URL('./show-and-pick.mjs', import.meta.url));
  for (const args of [['--out'], ['--out', '--text']]) {
    const run = spawnSync(process.execPath, [script, join(examples, 'options.json'), ...args], { encoding: 'utf8' });
    assert.equal(run.status, 1, args.join(' '));
    assert.match(run.stderr, /--out needs a file path/, args.join(' '));
  }
});

/** Runs the page's own script in node:vm against a DOM stub of the five elements it touches. */
function runPage(html, { checked = [], notes = '', clipboard = 'resolve' } = {}) {
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const element = () => ({ value: '', textContent: '', style: {}, calls: [], handlers: {},
    addEventListener(type, fn) { this.handlers[type] = fn; }, focus() { this.calls.push('focus'); }, select() { this.calls.push('select'); } });
  const els = Object.fromEntries(['copy', 'save', 'status', 'notes', 'fallback'].map((id) => [id, element()]));
  els.notes.value = notes;
  const page = { els, copied: [], blobs: [], clicks: [], revoked: [], timers: [] };
  vm.runInNewContext(script, {
    document: {
      querySelectorAll: (selector) => (selector === 'input[name=pick]:checked' ? checked.map((value) => ({ value })) : []),
      getElementById: (id) => els[id],
      createElement: () => ({ click() { page.clicks.push({ href: this.href, download: this.download }); } }),
    },
    navigator: { clipboard: { writeText: async (text) => { if (clipboard === 'reject') throw new Error('denied'); page.copied.push(text); } } },
    Blob: class { constructor(parts, options) { this.parts = parts; this.type = options?.type; page.blobs.push(this); } },
    URL: { createObjectURL: (blob) => `blob:${page.blobs.indexOf(blob)}`, revokeObjectURL: (url) => page.revoked.push(url) },
    setTimeout: (fn) => page.timers.push(fn),
  });
  return page;
}
const fenced = (text) => JSON.parse(/```json\n(.*)\n```$/s.exec(text)[1]);

test('page script: «결과 복사» gives one id for a single pick and an id list for a multi pick', async () => {
  const single = runPage(render({ ...base, template: 'options', options: one }), { checked: ['a'] });
  await single.els.copy.handlers.click();
  assert.equal(single.copied.length, 1);
  assert.deepEqual(fenced(single.copied[0]), { decision: 'S1', picked: 'a', notes: '' });
  const multi = runPage(render({ ...base, multi: true, template: 'options', options: one }), { checked: ['a', 'b'], notes: ' 둘 다 ' });
  await multi.els.copy.handlers.click();
  assert.deepEqual(fenced(multi.copied[0]), { decision: 'S1', picked: ['a', 'b'], notes: '둘 다' });
  const none = runPage(render({ ...base, template: 'options', options: one }));
  await none.els.copy.handlers.click();
  assert.deepEqual([none.copied, none.els.status.textContent], [[], '먼저 고르세요.']);
});

test('page script: when the clipboard refuses, the fallback textarea shows the text, takes focus and selects it', async () => {
  const page = runPage(render({ ...base, template: 'options', options: one }), { checked: ['b'], clipboard: 'reject' });
  await page.els.copy.handlers.click();
  assert.deepEqual(fenced(page.els.fallback.value), { decision: 'S1', picked: 'b', notes: '' });
  assert.equal(page.els.fallback.style.display, 'block');
  assert.deepEqual(page.els.fallback.calls, ['focus', 'select']);
  assert.match(page.els.status.textContent, /자동 복사가 막혔습니다/);
});

test('page script: «JSON 저장» keeps the notes, names the file NN-<step>.choice.json and revokes the URL only after a timeout', () => {
  const page = runPage(render({ ...base, template: 'options', options: one }), { checked: ['a'], notes: ' 서버 쪽 ' });
  page.els.save.handlers.click();
  assert.equal(page.blobs.length, 1);
  assert.deepEqual(JSON.parse(page.blobs[0].parts.join('')), { decision: 'S1', picked: 'a', notes: '서버 쪽' });
  assert.deepEqual(page.clicks, [{ href: 'blob:0', download: '04-screen.choice.json' }]);
  assert.deepEqual(page.revoked, [], 'revoked before the download could start');
  assert.equal(page.timers.length, 1);
  page.timers[0]();
  assert.deepEqual(page.revoked, ['blob:0']);
  assert.equal(page.els.status.textContent, '저장을 요청했습니다. 받아지지 않았으면 «결과 복사»를 쓰세요.');
});

test('at phone width the options table keeps a readable width and scrolls inside its wrapper instead of squeezing', () => {
  const html = render({ ...base, template: 'options', options: one });
  assert.match(html, /\.scroll table\{min-width:720px\}/);
});

test('importing the generator from a non-file entry (stdin) does not run or throw; the CLI still runs through a symlink', () => {
  const script = fileURLToPath(new URL('./show-and-pick.mjs', import.meta.url));
  const stdin = spawnSync(process.execPath, ['--input-type=module', '-'], { input: `await import(${JSON.stringify(script)}); console.log('imported');`, encoding: 'utf8' });
  assert.equal(stdin.status, 0, stdin.stderr);
  assert.equal(stdin.stdout.trim(), 'imported');
  const link = join(mkdtempSync(join(tmpdir(), 'show-and-pick-link-')), 'show-and-pick.mjs');
  symlinkSync(script, link);
  const linked = spawnSync(process.execPath, [link, join(examples, 'options.json'), '--text'], { encoding: 'utf8' });
  assert.equal(linked.status, 0, linked.stderr);
  assert.ok(linked.stdout.includes('D3'), linked.stdout);
});

test('every example decision ID has a prefix its stage section accepts in the menu spec checker', () => {
  for (const name of readdirSync(examples).filter((file) => file.endsWith('.json'))) {
    const { stage, decision } = JSON.parse(readFileSync(join(examples, name), 'utf8'));
    const section = STAGES.find((s) => s.token === String(stage));
    assert.ok(section, `${name}: stage ${stage} is no spec section`);
    assert.ok(section.prefixes.includes(decision[0]), `${name}: ${decision} cannot sit in section ${stage} (${section.prefixes.join(', ')})`);
  }
});

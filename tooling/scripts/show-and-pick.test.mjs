import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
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

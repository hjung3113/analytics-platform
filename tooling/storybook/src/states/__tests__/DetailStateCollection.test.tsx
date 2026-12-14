// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeStories } from '@storybook/react-vite';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import ts from 'typescript';
import { afterEach, expect, it } from 'vitest';
import { detailStates, type DetailStateDesign } from 'virtual:state-designs';
import { withPlatform } from '../../platform';
import * as stories from '../DetailStates.stories';

const CONTENT_PLAYS = [
  'drawer-multi-tab', 'drawer-single-content', 'drawer-mixed-tabs', 'drawer-invalid-tab', 'drawer-missing',
] as const;

const BROWSER_EXAMPLES = [
  'drawer-header-actions', 'drawer-footer', 'drawer-expanded',
  'drawer-regions-compact', 'drawer-regions-wide', 'drawer-regions-omitted',
  'drawer-navigation-compact', 'drawer-navigation-wide',
  'page-regions-compact', 'page-regions-wide', 'page-regions-omitted',
  'drawer-reading-initial', 'drawer-reading-held', 'drawer-reading-restored', 'drawer-reading-replaced',
  'page-reading-initial', 'page-reading-held', 'page-reading-restored', 'page-reading-replaced',
  'page-single-region-held', 'page-single-region-terminal', 'page-region-docked-drawer-held',
] as const;

const EXAMPLES = [...CONTENT_PLAYS, ...BROWSER_EXAMPLES] as const;

const BEHAVIORS = [
  'drawer-closed', 'drawer-opened-from-list', 'drawer-arrived-with-focus',
  'drawer-focus-return', 'drawer-focus-return-fallback', 'drawer-escape-priority',
  'drawer-slot-paused', 'drawer-slot-handed-off', 'drawer-identity-changed', 'drawer-list-left',
  'reading-restore-interrupted', 'reading-restore-expired',
] as const;

afterEach(cleanup);

const { AllStates, DrawerContent, DetailReading } = composeStories(stories, { decorators: [withPlatform] });

function expectDrawerChrome(drawer: HTMLElement, id: 'drawer-header-actions' | 'drawer-expanded') {
  const expanded = id === 'drawer-expanded';
  const element = drawer.querySelector('header');
  if (!element) throw new Error(`${id}: missing drawer header`);
  const header = within(element);
  expect(header.queryByText('EQ1042'), `${id}: record ID`).not.toBeNull();
  expect(header.queryByRole('link', { name: '증착 설비' })?.getAttribute('href'), `${id}: linked title`).toBe('/equipment/EQ1042');
  for (const name of ['링크 복사', '점검 보기', '상세 닫기']) {
    expect(header.queryByRole('button', { name }), `${id}: ${name}`).not.toBeNull();
  }
  const toggle = header.queryByRole('button', { name: /^(크게 보기|원래 크기로)$/ });
  expect(toggle?.getAttribute('aria-pressed'), `${id}: preset expansion`).toBe(String(expanded));
  expect(toggle?.getAttribute('aria-label'), `${id}: expansion action`).toBe(expanded ? '원래 크기로' : '크게 보기');
}

it('launches a mounted detail example for every approved runnable state', async () => {
  const { container } = render(<AllStates />);
  for (const id of EXAMPLES) {
    const card = container.querySelector<HTMLElement>(`[data-state-card="${id}"]`);
    if (!card) throw new Error(`${id}: missing DetailStateCollection card`);
    const launch = within(card).queryByRole('button', { name: '예시 열기' });
    if (!launch) throw new Error(`${id}: missing runnable DetailStateCollection example`);
    fireEvent.click(launch);
    if (id === 'page-region-docked-drawer-held') await within(card).findByRole('dialog', { name: '불러오는 중…' });
    const example = within(card).getByRole(id.startsWith('drawer-') ? 'dialog' : 'heading', {
      name: id === 'drawer-missing' ? 'EQ0999' : '증착 설비',
    });
    expect(example.closest('[data-detail-example]'), `${id}: DetailStateCollection opened no example`).not.toBeNull();
    if (id === 'drawer-header-actions' || id === 'drawer-expanded') expectDrawerChrome(example, id);
    if (id.includes('-reading-')) {
      // Let fixture-owned transitions finish before the next card unmounts the sample.
      const controls = card.querySelector('[data-detail-reading-controls]')!;
      await expect.poll(() => controls.getAttribute('data-reach'), { message: `${id}: reading example did not settle` }).toBe('ready');
      const held = card.querySelector('[data-detail-regions][hidden][inert]');
      expect(Boolean(held), `${id}: mounted hidden answer`).toBe(id.endsWith('-held'));
      const content = within(card);
      const loading = content.queryByText('설비 정보 읽는 중');
      expect(Boolean(loading), `${id}: reading stand-in`).toBe(id.endsWith('-initial') || id.endsWith('-held'));
      const draft = card.querySelector<HTMLInputElement>('input[aria-label="작성 중인 메모"]');
      if (id.endsWith('-held')) expect(held?.contains(draft), `${id}: mounted draft`).toBe(true);
      if (id.endsWith('-restored')) {
        expect(content.queryByText('갱신된 설비 정보'), `${id}: fresh answer`).not.toBeNull();
        expect(draft?.value, `${id}: preserved draft`).toBe('점검 메모');
      }
      if (id.endsWith('-replaced')) {
        expect(content.queryByText('설비 정보를 읽지 못했습니다'), `${id}: failure result`).not.toBeNull();
      }
      if (id.endsWith('-initial') || id.endsWith('-replaced')) expect(draft, `${id}: absent draft`).toBeNull();
    }
  }
  const ids = [...container.querySelectorAll('[data-state-card]')].map(card => card.getAttribute('data-state-card'));
  expect(ids.sort()).toEqual([...EXAMPLES, ...BEHAVIORS].sort());
});

function openHeldExample(id: (typeof BROWSER_EXAMPLES)[number]) {
  const { container } = render(<AllStates />);
  const card = container.querySelector<HTMLElement>(`[data-state-card="${id}"]`);
  if (!card) throw new Error(`${id}: missing DetailStateCollection card`);
  const content = within(card);
  fireEvent.click(content.getByRole('button', { name: '예시 열기' }));
  return { card, content };
}

it('opens a held single region and reveals the same answer and draft', async () => {
  const { card, content } = openHeldExample('page-single-region-held');
  const status = await content.findByRole('status');
  expect(status.textContent).toBe('불러오는 중…');
  expect(content.getByText('설비 정보 읽는 중').closest('[aria-hidden="true"][inert]')).not.toBeNull();
  const held = card.querySelector('[data-detail-held-body][hidden][inert]');
  const field = held?.querySelector('input');
  const heading = held?.querySelector('h3');
  expect(field?.value).toBe('점검 메모');
  expect(content.queryByRole('textbox', { name: '작성 중인 메모' })).toBeNull();

  fireEvent.click(content.getByRole('button', { name: '이전 답 표시' }));
  expect(content.getByRole('textbox', { name: '작성 중인 메모' })).toBe(field);
  expect(content.getByRole('heading', { name: '설비 정보' })).toBe(heading);
  expect(content.queryByRole('status')).toBeNull();
});

it.each([
  ['대상 없음 표시', '설비를 찾을 수 없습니다', undefined],
  ['권한 없음 표시', '설비 정보를 볼 권한이 없습니다', '권한이 필요하면 관리자에게 요청하세요.'],
])('replaces the single region answer with a terminal outcome (%s)', async (action, outcome, guidance) => {
  const { card, content } = openHeldExample('page-single-region-terminal');
  await content.findByText('설비를 찾을 수 없습니다');
  fireEvent.click(content.getByRole('button', { name: '예시 답 열기' }));
  const draft = content.getByRole('textbox', { name: '작성 중인 메모' });
  fireEvent.click(content.getByRole('button', { name: '다시 읽기' }));
  expect(card.querySelector('[data-detail-held-body][hidden][inert]')?.contains(draft)).toBe(true);
  fireEvent.click(content.getByRole('button', { name: action }));
  const message = content.getByRole('status');
  expect(within(message).getByText(outcome)).toBeTruthy();
  if (guidance) {
    expect(within(message).getByText(guidance)).toBeTruthy();
    expect(message.querySelector('svg.lucide-ban')).not.toBeNull();
    expect(message.classList.contains('bg-accent-warn-soft')).toBe(true);
  }
  expect(draft.isConnected).toBe(false);
  expect(card.querySelector('[data-detail-held-body]')).toBeNull();
  expect(content.queryByText('불러오는 중…')).toBeNull();
});

it('opens a concealed docked drawer and reveals its mounted draft', async () => {
  const { content } = openHeldExample('page-region-docked-drawer-held');
  await content.findByRole('status');
  const drawer = within(content.getByRole('dialog', { name: '불러오는 중…' }));
  expect(drawer.queryByRole('status')).toBeNull();
  expect(drawer.getByRole('button', { name: '상세 닫기' })).toBeTruthy();
  expect(drawer.queryByRole('button', { name: '점검 보기' })).toBeNull();
  expect(drawer.queryByRole('button', { name: '저장' })).toBeNull();
  expect(drawer.queryByRole('textbox', { name: '작성 중인 메모' })).toBeNull();
  const retained = drawer.getByLabelText('작성 중인 메모');

  fireEvent.click(content.getByRole('button', { name: '이전 답 표시' }));
  expect(drawer.getByRole('textbox', { name: '작성 중인 메모' })).toBe(retained);
  expect(drawer.getByRole('link', { name: '증착 설비' })).toBeTruthy();
  expect(content.queryByRole('status')).toBeNull();
});

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const states: Record<string, DetailStateDesign> = detailStates;
const titlesByFile = new Map<string, ReadonlySet<string>>();

const isTest = (node: ts.Expression) => ts.isIdentifier(node) && (node.text === 'it' || node.text === 'test');

function isSuite(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) return node.text === 'describe' || node.text === 'suite';
  if (!ts.isPropertyAccessExpression(node)) return false;
  if (node.name.text === 'describe') return isTest(node.expression);
  return ['serial', 'parallel', 'concurrent', 'sequential'].includes(node.name.text) && isSuite(node.expression);
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
    return unwrapExpression(node.expression);
  }
  return node;
}

function isDisabledSuite(callee: ts.Expression) {
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === 'skip' && isSuite(callee.expression);
  if (!ts.isCallExpression(callee) || !ts.isPropertyAccessExpression(callee.expression)) return false;
  const { name, expression } = callee.expression;
  const [argument] = callee.arguments;
  if (!argument || !isSuite(expression)) return false;
  const value = unwrapExpression(argument);
  if (name.text === 'skipIf') return value.kind === ts.SyntaxKind.TrueKeyword;
  if (name.text === 'runIf') return value.kind === ts.SyntaxKind.FalseKeyword;
  return isEmptyEach(callee);
}

function isEmptyEach(node: ts.CallExpression) {
  if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'each') return false;
  const [argument] = node.arguments;
  if (!argument) return false;
  const cases = unwrapExpression(argument);
  return ts.isArrayLiteralExpression(cases) && cases.elements.length === 0;
}

function testTitles(file: string) {
  const cached = titlesByFile.get(file);
  if (cached) return cached;
  const source = ts.createSourceFile(file, readFileSync(resolve(REPO_ROOT, file), 'utf8'), ts.ScriptTarget.Latest, true);
  const titles = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.arguments.length >= 2) {
      const callee = node.expression;
      if (isDisabledSuite(callee)) return;
      const each = ts.isCallExpression(callee) && ts.isPropertyAccessExpression(callee.expression)
        && callee.expression.name.text === 'each' && isTest(callee.expression.expression) && !isEmptyEach(callee);
      const title = node.arguments[0];
      const body = node.arguments[1];
      if ((isTest(callee) || each) && title && ts.isStringLiteralLike(title) && body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body))) {
        titles.add(title.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  titlesByFile.set(file, titles);
  return titles;
}

it('links evidence for every approved state to real test declarations', () => {
  expect(Object.keys(states).sort(), 'approved detail state IDs').toEqual([...EXAMPLES, ...BEHAVIORS].sort());
  for (const id of [...BEHAVIORS, ...BROWSER_EXAMPLES]) {
    expect(states[id]?.tests.length, `${id}: missing behavior test reference`).toBeGreaterThan(0);
  }
  const missing: string[] = [];
  for (const [id, entry] of Object.entries(states)) {
    for (const { file, name } of entry.tests) {
      try {
        if (!testTitles(file).has(name)) missing.push(`${id}: ${name} (${file})`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        missing.push(`${id}: ${name} (${file} is missing)`);
      }
    }
  }
  expect(missing, 'missing linked detail test declarations').toEqual([]);
});

it('runs the Storybook play assertions for drawer content', async () => {
  await DrawerContent.run();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('runs the Storybook play assertions for drawer and page readings', async () => {
  await DetailReading.run();
  expect(screen.getByText('설비 정보를 읽지 못했습니다')).toBeTruthy();
});

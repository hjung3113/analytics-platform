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

it('launches a mounted detail example for every approved runnable state', async () => {
  const { container } = render(<AllStates />);
  for (const id of EXAMPLES) {
    const card = container.querySelector<HTMLElement>(`[data-state-card="${id}"]`);
    if (!card) throw new Error(`${id}: missing DetailStateCollection card`);
    const launch = within(card).queryByRole('button', { name: '예시 열기' });
    if (!launch) throw new Error(`${id}: missing runnable DetailStateCollection example`);
    fireEvent.click(launch);
    const example = within(card).getByRole(id.startsWith('drawer-') ? 'dialog' : 'heading', {
      name: id === 'drawer-missing' ? 'EQ0999' : '증착 설비',
    });
    expect(example.closest('[data-detail-example]'), `${id}: DetailStateCollection opened no example`).not.toBeNull();
    if (id.includes('-reading-')) {
      // Let fixture-owned transitions finish before the next card unmounts the sample.
      const controls = card.querySelector('[data-detail-reading-controls]')!;
      await expect.poll(() => controls.getAttribute('data-reach'), { message: `${id}: reading example did not settle` }).toBe('ready');
      const held = card.querySelector('[data-detail-regions][hidden][inert]');
      expect(Boolean(held), `${id}: mounted hidden answer`).toBe(id.endsWith('-held'));
      const content = within(card);
      if (id.endsWith('-restored')) expect(content.getByText('갱신된 설비 정보')).toBeTruthy();
      if (id.endsWith('-replaced')) expect(content.getByText('설비 정보를 읽지 못했습니다')).toBeTruthy();
    }
  }
  const ids = [...container.querySelectorAll('[data-state-card]')].map(card => card.getAttribute('data-state-card'));
  expect(ids.sort()).toEqual([...EXAMPLES, ...BEHAVIORS].sort());
});

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const states: Record<string, DetailStateDesign> = detailStates;
const titlesByFile = new Map<string, ReadonlySet<string>>();

function testTitles(file: string) {
  const cached = titlesByFile.get(file);
  if (cached) return cached;
  const source = ts.createSourceFile(file, readFileSync(resolve(REPO_ROOT, file), 'utf8'), ts.ScriptTarget.Latest, true);
  const titles = new Set<string>();
  const registration = (node: ts.Expression) => ts.isIdentifier(node) && (node.text === 'it' || node.text === 'test');
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.arguments.length >= 2) {
      const callee = node.expression;
      const each = ts.isCallExpression(callee) && ts.isPropertyAccessExpression(callee.expression)
        && callee.expression.name.text === 'each' && registration(callee.expression.expression);
      const title = node.arguments[0];
      const body = node.arguments[1];
      if ((registration(callee) || each) && title && ts.isStringLiteralLike(title) && body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body))) {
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
    if (id === 'drawer-list-left') continue;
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

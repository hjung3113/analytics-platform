import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, type QueryState } from '@ap/kernel';
import { Card } from '@ap/ui';
import { QueryView } from '../StateView';
import { DockLayout } from '../dock/DockLayout';

vi.mock('../dock/DockEngine', () => new Promise(() => {}));
afterEach(cleanup);

// Like ScreenLoading.surface.test.tsx, anchor the token read at the repo root for turbo.
const REPO_ROOT = resolve(process.cwd(), '../../..');
const tokens = readFileSync(resolve(REPO_ROOT, 'packages/sdk/ui/src/styles/tokens.css'), 'utf8');
const rootBlock = tokens.slice(tokens.indexOf(':root'), tokens.indexOf('}', tokens.indexOf(':root')));
const styles = readFileSync(resolve(REPO_ROOT, 'packages/sdk/components/src/styles.css'), 'utf8');
// jsdom does not apply Tailwind utilities or @scope. Read the scoped paint from the stylesheet and match its boundaries in the DOM.
const scopedPaint = /@scope \(([^()]+)\) to \(([^()]+)\)\s*\{\s*([^\s{]+)\s*\{\s*@apply [^;]*\bbg-surface-([\w-]+)/.exec(styles);

function tokenRgb(name: string): number[] {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(rootBlock);
  if (!match) throw new Error(`token ${name} not found`);
  const value = match[1].replace(/\/\*.*?\*\//g, '').trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) return tokenRgb(ref[1]);
  const channels = value.split(/\s+/).map(Number);
  if (channels.length !== 3 || channels.some(Number.isNaN)) throw new Error(`token ${name} is not an RGB triple: ${value}`);
  return channels;
}

function surfaceBehind(skeleton: Element) {
  for (let node = skeleton.parentElement; node; node = node.parentElement) {
    if (scopedPaint && node.matches(scopedPaint[3])) {
      const scope = node.closest(scopedPaint[1]);
      const boundary = node.closest(scopedPaint[2]);
      if (scope && !scope.contains(boundary)) return { element: node, rgb: tokenRgb(`--surface-${scopedPaint[4]}`) };
    }
    const surface = /(?:^|\s)bg-surface-([\w-]+)/.exec(node.className)?.[1];
    if (surface) return { element: node, rgb: tokenRgb(`--surface-${surface}`) };
  }
  return { element: document.body, rgb: tokenRgb('--surface-canvas') };
}

function loadingSurfaces() {
  const status = screen.getByRole('status');
  expect(status).toHaveAttribute('aria-busy', 'true');
  const skeletons = [...status.querySelectorAll('.bg-surface-blocked')];
  expect(skeletons.length).toBeGreaterThan(0);
  return skeletons.map(surfaceBehind);
}

it('paints a contrasting surface while the Dock engine chunk is pending', () => {
  render(<I18nProvider><DockLayout
    panels={[{ id: 'a', title: 'A', render: () => null }]}
    layout={{ type: 'group', active: 'a', panels: ['a'] }}
    onLayoutChange={() => {}} separatorLabel={() => 'Resize'} label="Dock"
  /></I18nProvider>);
  for (const { rgb } of loadingSurfaces()) expect(rgb).not.toEqual(tokenRgb('--surface-canvas'));
});

const pending: QueryState<never> = { response: null, status: 'loading', refetch: vi.fn(), missing: [], completedAt: null };
const query = <QueryView query={pending}>{() => null}</QueryView>;

it('paints a contrasting surface for a first query on the page canvas', () => {
  render(<I18nProvider>{query}</I18nProvider>);
  for (const { rgb } of loadingSurfaces()) expect(rgb).not.toEqual(tokenRgb('--surface-canvas'));
});

it('adds no painted surface to the default query skeleton inside a card', () => {
  render(<I18nProvider><Card data-testid="existing-card">{query}</Card></I18nProvider>);
  for (const { element } of loadingSurfaces()) expect(element).toBe(screen.getByTestId('existing-card'));
});

it('uses the closer explicit canvas when a card contains a canvas region', () => {
  render(<I18nProvider><Card><div className="bg-surface-canvas">{query}</div></Card></I18nProvider>);
  for (const { rgb } of loadingSurfaces()) expect(rgb).not.toEqual(tokenRgb('--surface-canvas'));
});

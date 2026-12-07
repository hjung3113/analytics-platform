import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider, type QueryState } from '@ap/kernel';
import { Card } from '@ap/ui';
import { QueryView } from '../StateView';
import { Panel } from '../archetypes/Panel';
import { DockLayout } from '../dock/DockLayout';
import { itemAt } from '../itemAt';

vi.mock('../dock/DockEngine', () => new Promise(() => {}));
afterEach(cleanup);

// Like ScreenLoading.surface.test.tsx, anchor the token read at the repo root for turbo.
const REPO_ROOT = resolve(process.cwd(), '../../..');
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = withoutComments(readFileSync(resolve(REPO_ROOT, 'packages/sdk/ui/src/styles/tokens.css'), 'utf8'));
const semantic = withoutComments(readFileSync(resolve(REPO_ROOT, 'packages/sdk/ui/src/styles/semantic.css'), 'utf8'));
const compat = withoutComments(readFileSync(resolve(REPO_ROOT, 'packages/sdk/ui/src/styles/compat.css'), 'utf8'));
const uiEntry = withoutComments(readFileSync(resolve(REPO_ROOT, 'packages/sdk/ui/src/styles/index.css'), 'utf8'));
const styles = withoutComments(readFileSync(resolve(REPO_ROOT, 'packages/sdk/components/src/styles.css'), 'utf8'));
const rootBlock = tokens.slice(tokens.indexOf(':root'), tokens.indexOf('}', tokens.indexOf(':root')));

function tokenRgb(name: string): number[] {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(rootBlock + semantic);
  if (!match) throw new Error(`token ${name} not found`);
  const value = itemAt(match, 1).trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(value);
  if (ref) return tokenRgb(itemAt(ref, 1));
  const channels = value?.split(/\s+/).map(Number);
  if (channels?.length !== 3 || channels?.some(Number.isNaN)) throw new Error(`token ${name} is not an RGB triple: ${value}`);
  return channels;
}

// jsdom does not apply the generated Tailwind CSS. Resolve the frame background
// from its stylesheet and the nearest explicit surface in the rendered DOM.
const loadingSelector = /(\.[\w-]+)\s*\{\s*background-color: var\(--ap-query-loading-background, transparent\);/.exec(styles)?.[1];
const frameToken = /--ap-query-loading-background: rgb\(var\((--[\w-]+)\)\);/.exec(compat)?.[1];
const clearIsTransparent = /@utility ap-query-loading-clear\s*\{[^}]*--ap-query-loading-background: transparent;/.test(compat);
const bodyHasFrame = /body\s*\{[^}]*@apply ap-query-loading-frame;/.test(uiEntry);
const surfaceRoles = new Map([...compat.matchAll(/@utility (bg-surface-[\w-]+)\s*\{\s*@apply ap-query-loading-(frame|clear);\s*\}/g)]
  .map(([, surface, role]) => [surface, role]));

function surfaceBehind(skeleton: Element) {
  const ancestors: Element[] = [];
  for (let node = skeleton.parentElement; node; node = node.parentElement) ancestors.push(node);
  const surfaceClass = (element: Element) => [...element.classList].find(name => name.startsWith('bg-surface-'));
  const painted = ancestors.find(element => surfaceClass(element)) ?? document.body;
  const surface = surfaceClass(painted);
  const fallback = loadingSelector && ancestors.find(element => element.matches(loadingSelector));
  const frameRole = ancestors.map(element => {
    const surface = surfaceClass(element);
    const role = surface ? surfaceRoles.get(surface) : undefined;
    return role ?? (element.classList.contains('ap-query-loading-clear') ? 'clear' : undefined);
  })
    .find(role => role === 'frame' || (role === 'clear' && clearIsTransparent));
  if (fallback && frameToken && (frameRole === 'frame' || (frameRole === undefined && bodyHasFrame))) {
    return { element: fallback, rgb: tokenRgb(frameToken) };
  }
  const surfaceToken = surface?.split('/')[0];
  return { element: painted, rgb: tokenRgb(surfaceToken ? `--${surfaceToken.slice(3)}` : '--surface-canvas') };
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
  for (const { rgb } of loadingSurfaces()) expect(rgb).not.toEqual(tokenRgb('--surface-blocked'));
});

const pending: QueryState<never> = { response: null, status: 'loading', refetch: vi.fn(), missing: [], completedAt: null };
const query = <QueryView query={pending}>{() => null}</QueryView>;

it('paints a contrasting surface for a first query on the page canvas', () => {
  render(<I18nProvider>{query}</I18nProvider>);
  for (const { rgb } of loadingSurfaces()) expect(rgb).not.toEqual(tokenRgb('--surface-blocked'));
});

it.each([undefined, 'bg-surface-raised'])('adds no frame inside a card with class override %s', className => {
  render(<I18nProvider><Card className={className} data-testid="existing-card">{query}</Card></I18nProvider>);
  for (const { element } of loadingSurfaces()) expect(element).toBe(screen.getByTestId('existing-card'));
});

it.each([['Card', Card], ['Panel', Panel]] as const)('adds no frame inside a translucent %s', (_name, Surface) => {
  render(<I18nProvider><Surface className="bg-surface-card/80">{query}</Surface></I18nProvider>);
  const surface = screen.getByRole('status').closest('[class~="bg-surface-card/80"]');
  expect(surface).toBeInTheDocument();
  for (const { element } of loadingSurfaces()) expect(element).toBe(surface);
});

it('uses the closer explicit canvas when a card contains a canvas region', () => {
  render(<I18nProvider><Card><div className="bg-surface-canvas">{query}</div></Card></I18nProvider>);
  for (const { rgb } of loadingSurfaces()) expect(rgb).not.toEqual(tokenRgb('--surface-blocked'));
});

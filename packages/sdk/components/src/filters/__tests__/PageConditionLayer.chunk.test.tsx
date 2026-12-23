import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useLayoutEffect, type ComponentType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { contextCapabilities, groupId, spaceId, type PageConditions } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testSpace } from '@ap/kernel/testing';
import { itemAt } from '../../itemAt';
import { lazyChunk } from '../../lazyChunk';
import { PageConditionCategories, type PageConditionCategoriesProps } from '../PageConditionCategories';
import { PageConditionLayer } from '../PageConditionLayer';

/** The layer while its editor is still downloading, or could not be (#4523). */
type Module = { default: ComponentType<PageConditionCategoriesProps> };
let downloads: { arrive: () => Promise<void>; fail: () => Promise<void> }[] = [];
const handle = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../pageConditionChunk', () => ({ get pageConditionChunk() { return handle.current; } }));

const label = (ko: string) => ({ ko, en: ko });
const declaration: PageConditions = { categories: [
  { id: 'query', label: label('검색'), kind: { type: 'search', key: 'q' } },
  { id: 'period', label: label('기간'), kind: { type: 'date', from: 'start', to: 'end' } },
] };
const layer = (open: boolean, focusCategoryId?: string, id = 'layer') => <I18nProvider><PageConditionLayer id={id} open={open} focusCategoryId={focusCategoryId}
  onClose={() => {}} onEditContext={() => {}} globalSummary={null} footer={<button>적용</button>} declaration={declaration} values={{}} inputsKey="" onChange={() => {}} /></I18nProvider>;
/** As a host mounts it: `downloadAhead` keeps the failures of what it starts out of the page's own notice. */
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: label('개요'), icon: House, space: spaceId('mars') }], menus: [{
  id: 'home', primary: true, group: groupId('overview'), label: label('홈'), description: label(''), path: '/', icon: House, permission: 'platform:view', requiresScope: false,
  pageType: 'analysis', context: contextCapabilities({}), features: { export: false, savedView: false, annotate: false, compare: false, board: false }, query: { mode: 'live' }, pageKeys: [],
}] });
type Ahead = (start: () => readonly Promise<unknown>[] | undefined) => void;
const title = () => screen.getByRole('heading', { name: '페이지 조건' });
const editor = () => screen.queryByRole('searchbox', { name: '검색' });

beforeEach(() => {
  downloads = []; mounted = {}; failures = 0; quiet = 0; view = null; runner = undefined;
  handle.current = lazyChunk<PageConditionCategoriesProps>(() => new Promise<Module>((resolve, reject) => {
    downloads.push({
      arrive: () => act(async () => { resolve({ default: PageConditionCategories }); }),
      fail: () => act(async () => { reject(new TypeError('Failed to fetch dynamically imported module: /assets/editor.js')); }),
    });
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/**
 * Who downloads, who tells of a failure and what each layer shows, for every state of the chunk: not started, on its way ahead of need, on its
 * way for an opening, arrived and failed. `notices`: failures the host was not told to keep quiet, so its page notice shows them.
 */
type Shows = 'closed' | 'loading' | 'editor' | 'error';
const steps = {
  'a closed': () => set({ a: false }), 'a open': () => set({ a: true }), 'b closed': () => set({ b: false }), 'b open': () => set({ b: true }),
  arrives: () => itemAt(downloads, downloads.length - 1).arrive(),
  fails: async () => { failures += 1; await itemAt(downloads, downloads.length - 1).fail(); },
  'a retries': () => { fireEvent.click(within(box('a')).getByRole('button', { name: '다시 시도' })); },
};
type Step = keyof typeof steps;
let mounted: { a?: boolean; b?: boolean } = {};
let failures = 0;
let quiet = 0;
let view: ReturnType<typeof render> | null = null;
let runner: Ahead | undefined;
/** What the layers showed when the last change of theirs was first on screen, before anything that waits could follow. */
let firstCommit: { a?: Shows; b?: Shows } | null = null;
const box = (id: 'a' | 'b') => document.getElementById(id)!;
function set(next: typeof mounted) {
  mounted = { ...mounted, ...next };
  const ui = page(mounted);
  firstCommit = null;
  if (view) view.rerender(ui); else view = render(ui);
}
function Commit() {
  useLayoutEffect(() => { firstCommit ??= { ...(mounted.a !== undefined && { a: shows('a') }), ...(mounted.b !== undefined && { b: shows('b') }) }; });
  return null;
}
const page = ({ a, b }: typeof mounted) => <I18nProvider><PlatformProvider adapter={testAdapter()} registry={registry} downloadAhead={runner}>
  {a !== undefined && <div key="a">{layer(a, undefined, 'a')}</div>}{b !== undefined && <div key="b">{layer(b, undefined, 'b')}</div>}<Commit />
</PlatformProvider></I18nProvider>;
function shows(id: 'a' | 'b'): Shows {
  if (box(id).hidden) return 'closed';
  const inside = within(box(id));
  if (inside.queryByRole('searchbox', { name: '검색' })) return 'editor';
  if (inside.queryByRole('button', { name: '다시 시도' })) return 'error';
  if (box(id).querySelector('[aria-busy="true"]')) return 'loading';
  throw new Error(`Layer ${id} is open and shows neither the editor, an error nor that it is loading`);
}
type Seen = { downloads: number; notices: number; a: Shows; b?: Shows };
const seen = (downloads: number, notices: number, a: Shows, b?: Shows): Seen => ({ downloads, notices, a, ...(b && { b }) });
const paths: [name: string, path: [Step, Seen][]][] = [
  // Not started.
  ['ahead, arrives', [['a closed', seen(1, 0, 'closed')], ['arrives', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'editor')], ['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'editor')], ['b open', seen(1, 0, 'editor', 'editor')]]],
  ['opened cold, arrives', [['a open', seen(1, 0, 'loading')], ['arrives', seen(1, 0, 'editor')]]],
  // On its way ahead of need.
  ['ahead, fails closed: nobody is told, and only an opening downloads again', [['a closed', seen(1, 0, 'closed')], ['fails', seen(1, 0, 'closed')], ['b closed', seen(1, 0, 'closed', 'closed')], ['a open', seen(2, 0, 'loading', 'closed')], ['arrives', seen(2, 0, 'editor', 'closed')]]],
  ['ahead, opened, arrives', [['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'loading')], ['arrives', seen(1, 0, 'editor')]]],
  ['ahead, opened, fails: the opening downloads for itself and tells of its own failure', [['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'loading')], ['fails', seen(2, 0, 'loading')], ['fails', seen(2, 1, 'error')]]],
  ['ahead, opened, closed, opened', [['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'loading')], ['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'loading')], ['fails', seen(2, 0, 'loading')], ['arrives', seen(2, 0, 'editor')]]],
  ['ahead, opened, closed, fails: the opening stands', [['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'loading')], ['a closed', seen(1, 0, 'closed')], ['fails', seen(2, 0, 'closed')], ['fails', seen(2, 1, 'closed')]]],
  ['ahead, another layer closed and then opened', [['a closed', seen(1, 0, 'closed')], ['b closed', seen(1, 0, 'closed', 'closed')], ['b open', seen(1, 0, 'closed', 'loading')], ['arrives', seen(1, 0, 'closed', 'editor')]]],
  // On its way for an opening.
  ['opened, closed, fails: told as the opening it was for', [['a open', seen(1, 0, 'loading')], ['a closed', seen(1, 0, 'closed')], ['fails', seen(1, 1, 'closed')], ['a open', seen(2, 1, 'loading')], ['arrives', seen(2, 1, 'editor')]]],
  ['opened, closed, opened, fails', [['a open', seen(1, 0, 'loading')], ['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'loading')], ['fails', seen(1, 1, 'error')]]],
  ['opened, closed, opened, arrives', [['a open', seen(1, 0, 'loading')], ['a closed', seen(1, 0, 'closed')], ['a open', seen(1, 0, 'loading')], ['arrives', seen(1, 0, 'editor')]]],
  ['opened, another layer closed, fails', [['a open', seen(1, 0, 'loading')], ['b closed', seen(1, 0, 'loading', 'closed')], ['fails', seen(1, 1, 'error', 'closed')]]],
  ['opened, another layer opened, fails: one failure, told once', [['a open', seen(1, 0, 'loading')], ['b open', seen(1, 0, 'loading', 'loading')], ['fails', seen(1, 1, 'error', 'error')]]],
  // Failed.
  ['failed, retried, fails, retried, arrives', [['a open', seen(1, 0, 'loading')], ['fails', seen(1, 1, 'error')], ['a retries', seen(2, 1, 'loading')], ['fails', seen(2, 2, 'error')], ['a retries', seen(3, 2, 'loading')], ['arrives', seen(3, 2, 'editor')]]],
  ['failed, closed, opened, arrives', [['a open', seen(1, 0, 'loading')], ['fails', seen(1, 1, 'error')], ['a closed', seen(1, 1, 'closed')], ['a open', seen(2, 1, 'loading')], ['arrives', seen(2, 1, 'editor')]]],
  ['failed, closed, opened, fails', [['a open', seen(1, 0, 'loading')], ['fails', seen(1, 1, 'error')], ['a closed', seen(1, 1, 'closed')], ['a open', seen(2, 1, 'loading')], ['fails', seen(2, 2, 'error')]]],
  ['failed, another layer closed and then opened, arrives: the first keeps its error until its own retry', [['a open', seen(1, 0, 'loading')], ['fails', seen(1, 1, 'error')], ['b closed', seen(1, 1, 'error', 'closed')], ['b open', seen(2, 1, 'error', 'loading')], ['arrives', seen(2, 1, 'error', 'editor')], ['a retries', seen(2, 1, 'editor', 'editor')]]],
];
it.each(paths)('%s', async (_, path) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  runner = start => { for (const download of start() ?? []) download.catch(() => { quiet += 1; }); };
  for (const [index, [step, expected]] of path.entries()) {
    await act(async () => { await steps[step](); });
    const now = { downloads: downloads.length, notices: failures - quiet, a: shows('a'), ...(mounted.b !== undefined && { b: shows('b') }) };
    expect(now, `${index + 1}. ${step}`).toEqual(expected);
    if (step === 'a open' || step === 'b open') { const { a, b } = expected; expect(firstCommit, `${index + 1}. ${step}, first commit`).toEqual({ a, ...(b && { b }) }); }
  }
});

it('downloads nothing while closed on a host that cannot keep such a failure quiet', () => {
  set({ a: false });
  expect(downloads).toHaveLength(0);
});

it('opens at once while the editor is on its way, and gives the category its focus when it comes', async () => {
  render(layer(true, 'period'));
  expect(title()).toHaveFocus();
  expect(screen.getByRole('button', { name: '적용' })).toBeVisible();
  expect(editor()).toBeNull();
  await itemAt(downloads, 0).arrive();
  expect(editor()).toBeVisible();
  expect(screen.getByRole('heading', { name: '기간' })).toHaveFocus();
});

it('leaves focus where the person moved it before the editor came', async () => {
  render(layer(true, 'period'));
  const close = screen.getByRole('button', { name: '페이지 조건 닫기' });
  close.focus();
  await itemAt(downloads, 0).arrive();
  expect(editor()).toBeVisible();
  expect(close).toHaveFocus();
});

it('leaves focus on the title when the person came back to it before the editor came', async () => {
  render(layer(true, 'period'));
  screen.getByRole('button', { name: '페이지 조건 닫기' }).focus();
  title().focus();
  await itemAt(downloads, 0).arrive();
  expect(editor()).toBeVisible();
  expect(title()).toHaveFocus();
});

it('leaves focus where the page sent it as the title received it', async () => {
  const close = () => screen.getByRole('button', { name: '페이지 조건 닫기' });
  render(<div onFocus={event => { if (event.target === title()) close().focus(); }}>{layer(true, 'period')}</div>);
  expect(close()).toHaveFocus();
  await itemAt(downloads, 0).arrive();
  expect(editor()).toBeVisible();
  expect(close()).toHaveFocus();
});

it('gives the category its focus inside a shadow root too', async () => {
  const outer = document.body.appendChild(document.createElement('div'));
  const root = outer.attachShadow({ mode: 'open' });
  const container = root.appendChild(document.createElement('div'));
  render(layer(true, 'period'), { container });
  const inside = within(container);
  expect(root.activeElement).toBe(inside.getByRole('heading', { name: '페이지 조건' }));
  await itemAt(downloads, 0).arrive();
  expect(root.activeElement).toBe(inside.getByRole('heading', { name: '기간' }));
  outer.remove();
});

it.each([['period', '기간'], [undefined, '페이지 조건']])('keeps the keyboard in the layer through «다시 시도» (category %s)', async (category, heading) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(layer(true, category));
  await itemAt(downloads, 0).fail();
  const retry = screen.getByRole('button', { name: '다시 시도' });
  retry.focus();
  fireEvent.click(retry);
  expect(title()).toHaveFocus();
  await itemAt(downloads, downloads.length - 1).arrive();
  expect(editor()).toBeVisible();
  expect(screen.getByRole('heading', { name: heading })).toHaveFocus();
});

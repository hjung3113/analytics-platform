import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentType } from 'react';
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
const layer = (open: boolean, focusCategoryId?: string) => <I18nProvider><PageConditionLayer id="layer" open={open} focusCategoryId={focusCategoryId}
  onClose={() => {}} onEditContext={() => {}} globalSummary={null} footer={<button>적용</button>} declaration={declaration} values={{}} inputsKey="" onChange={() => {}} /></I18nProvider>;
/** As a host mounts it: `downloadAhead` keeps the failures of what it starts out of the page's own notice. */
const registry = createRegistry({ spaces: [testSpace()], groups: [{ id: groupId('overview'), label: label('개요'), icon: House, space: spaceId('mars') }], menus: [{
  id: 'home', primary: true, group: groupId('overview'), label: label('홈'), description: label(''), path: '/', icon: House, permission: 'platform:view', requiresScope: false,
  pageType: 'analysis', context: contextCapabilities({}), features: { export: false, savedView: false, annotate: false, compare: false, board: false }, query: { mode: 'live' }, pageKeys: [],
}] });
const hosted = (open: boolean, downloadAhead?: Ahead) => <I18nProvider><PlatformProvider adapter={testAdapter()} registry={registry} downloadAhead={downloadAhead}>{layer(open, 'period')}</PlatformProvider></I18nProvider>;
type Ahead = (start: () => readonly Promise<unknown>[] | undefined) => void;
const title = () => screen.getByRole('heading', { name: '페이지 조건' });
const editor = () => screen.queryByRole('searchbox', { name: '검색' });

beforeEach(() => {
  downloads = [];
  handle.current = lazyChunk<PageConditionCategoriesProps>(() => new Promise<Module>((resolve, reject) => {
    downloads.push({
      arrive: () => act(async () => { resolve({ default: PageConditionCategories }); }),
      fail: () => act(async () => { reject(new TypeError('Failed to fetch dynamically imported module: /assets/editor.js')); }),
    });
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('downloads the editor while the layer is closed and draws it in the first commit of an opening', async () => {
  const ahead: Ahead = start => { start(); };
  const { rerender } = render(hosted(false, ahead));
  expect(downloads).toHaveLength(1);
  await itemAt(downloads, 0).arrive();
  rerender(hosted(true, ahead));
  expect(editor()).toBeVisible();
  expect(screen.getByRole('heading', { name: '기간' })).toHaveFocus();
  expect(downloads).toHaveLength(1);
});

it('leaves the failure of a download nobody asked for to the host, and downloads again on opening', async () => {
  const handled: unknown[] = [];
  const ahead: Ahead = start => { for (const download of start() ?? []) download.catch((error: unknown) => { handled.push(error); }); };
  const { rerender } = render(hosted(false, ahead));
  await itemAt(downloads, 0).fail();
  expect(handled).toHaveLength(1);
  rerender(hosted(true, ahead));
  expect(downloads).toHaveLength(2);
  await itemAt(downloads, 1).arrive();
  expect(editor()).toBeVisible();
});

it('downloads nothing while closed on a host that cannot keep such a failure quiet', () => {
  render(hosted(false));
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

it('says that the editor could not be loaded and loads it again on request', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(layer(true));
  await itemAt(downloads, 0).fail();
  const retry = screen.getByRole('button', { name: '다시 시도' });
  expect(screen.getByRole('button', { name: '페이지 조건 닫기' })).toBeVisible();
  const before = downloads.length;
  fireEvent.click(retry);
  expect(downloads).toHaveLength(before + 1);
  await itemAt(downloads, before).arrive();
  expect(editor()).toBeVisible();
});

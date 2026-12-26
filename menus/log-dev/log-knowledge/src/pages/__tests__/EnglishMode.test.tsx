// @vitest-environment jsdom
/** English mode of bundle F (#3761): unified search, model browser, model profile and catalog management show English and no Hangul. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { I18nProvider, PlatformProvider, useI18n } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import type { KnowledgeSearchData, KnowledgeSearchItem } from '../../endpoints';
import { CATALOG_MANAGE_PERMISSION, vendorsEndpoint } from '../../endpoints';
import { filterSpecsFor } from '../CatalogTable';
import CatalogManagement from '../CatalogManagement';
import ModelExplore from '../models/ModelExplore';
import ModelProfile from '../models/ModelProfile';
import { MODEL_ID, Providers, admin, makeAdapter, profileOf, type Kit } from '../models/test-support';
import { chosenIds } from '../catalogModel';
import { useCatalogOptions, useOptionPicker } from '../useCatalogOptions';
import KnowledgeSearch from '../search/KnowledgeSearch';
import { knowledgeRegistry, treeWith } from '../test-support';

/** The language switch of the shell's rail, in place: to the other language (the tests start in English). */
function useFlipLang() {
  const { lang, setLang } = useI18n();
  return () => setLang(lang === 'en' ? 'ko' : 'en');
}

const hiddenFilters = () => ((window.history.state as { apHidden?: { pairs: [string, string][] } } | null)?.apHidden?.pairs ?? [])
  .filter(([key]) => key === 'filter').map(([, value]) => value);

const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
const at = '2026-10-01T00:00:00.000Z';
const viewer = testSession(['platform:view']);
const searchRegistry = knowledgeRegistry(['knowledge:catalog-manage'], { homeMenuId: 'log-knowledge-search', description: { ko: '검색', en: 'Search' } });
const item: KnowledgeSearchItem = {
  itemId: '00000005-0000-4000-8000-000000000001', itemNo: 1501, title: 'Step start delay', excerpt: 'Observed on the latest Revision', typeCode: 'anomaly', revisionNo: 2,
  publicationState: 'published', verificationState: 'verified', processingState: 'open', publishedAt: at,
  owner: { modelId: '00000003-0000-4000-8000-000000000001', modelCode: 'MX-100', modelName: 'MX-100', softwareId: null, softwareLabel: null },
  reasons: ['observed_same_direction'], stage: 1, expectedOnly: true, relatedCount: 2,
};
const searchData = (): KnowledgeSearchData => ({
  version: 'v0', interpretation: { original: 'STEP_PROCESS before PROCESS_START', tokens: [], direction: { origin: 'operator', source: 'STEP_PROCESS', target: 'PROCESS_START', kind: 'all', swapped: false } },
  items: [item], opposite: null, oppositeHasMore: false, hasMore: true, nextCursor: null, capped: true, indexLag: { lagSeconds: 30, backfill: { state: 'running', percent: 40 } },
});
const vendor = { id: '00000001-0000-4000-8000-000000000001', code: 'ALPHA', name: 'Alpha Semicap', active: true, modelCount: 2, version: '1', createdAt: at, updatedAt: at };
const retiredModel = { id: '00000003-0000-4000-8000-000000000005', code: 'B-30', name: 'Beta 30', active: false, vendorId: vendor.id, vendorName: 'Alpha Semicap', processes: [], softwareCount: 2, latestSoftwareLabel: 'v2.0', version: '1', createdAt: at, updatedAt: at };
const liveModel = { ...retiredModel, id: '00000003-0000-4000-8000-000000000006', code: 'A-100', name: 'Alpha 100', active: true, softwareCount: 0, latestSoftwareLabel: null };
const zetaVendor = { ...vendor, id: '00000001-0000-4000-8000-000000000002', code: 'ZETA', name: 'Zeta Corp', active: false };

/** Text, the text attributes a reader hears and the accessible name of every element: none may hold Hangul. */
function hangulIn(container: HTMLElement): string[] {
  const leaks: string[] = [];
  for (const el of [container, ...container.querySelectorAll('*')]) {
    const own = [...el.childNodes].filter(node => node instanceof Text).map(node => node.data).join('');
    if (HANGUL.test(own)) leaks.push(`text "${own.trim()}" on ${el.tagName.toLowerCase()}`);
    for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) if (HANGUL.test(el.getAttribute(attr) ?? '')) leaks.push(`${attr} "${el.getAttribute(attr)}" on ${el.tagName.toLowerCase()}`);
    const labelled = el.getAttribute('aria-labelledby')?.split(' ').map(id => document.getElementById(id)?.textContent ?? '').join(' ') ?? '';
    if (HANGUL.test(labelled)) leaks.push(`aria-labelledby "${labelled}" on ${el.tagName.toLowerCase()}`);
  }
  return leaks;
}

const storedPreferences = new Map<string, string>();

// The account language comes from the kernel's storage key; the test's storage is a Map, defined once.
Object.defineProperty(window, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => storedPreferences.get(key) ?? null,
  setItem: (key: string, value: string) => { storedPreferences.set(key, value); },
  removeItem: (key: string) => { storedPreferences.delete(key); },
  clear: () => storedPreferences.clear(),
} });
beforeEach(() => { storedPreferences.set('platform:lang', 'en'); stubCompactTableGeometry(); });
afterEach(() => { cleanup(); storedPreferences.clear(); vi.restoreAllMocks(); });

describe('unified search in English mode (#3761)', () => {
  const adapter = testAdapter({ session: () => viewer, menuQuery: async (req: MenuQuery) => (req.endpoint === 'logKnowledge.search' ? ok(searchData()) : ok({ rows: [], total: 0 })) });
  function mount(search = '?q=STEP_PROCESS%20before%20PROCESS_START') {
    window.history.replaceState(null, '', `/log/knowledge/search${search}`);
    return render(treeWith({ registry: searchRegistry, adapter, ui: <KnowledgeSearch /> }));
  }
  it('names the query box, the actions and the result list in English, with no Hangul', async () => {
    const { container } = mount();
    expect(await screen.findByText('Match reasons')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Knowledge search query' }).getAttribute('placeholder')).toBe('e.g. search pressure');
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Event order search' })).toBeTruthy();
    const results = screen.getByRole('region', { name: 'Search results' });
    expect(within(results).getByText('Search results · more available')).toBeTruthy();
    expect(within(results).getByText('Match reasons')).toBeTruthy();
    expect(within(results).getByText('Expected by specification')).toBeTruthy();
    expect(within(results).getByText('Index lag')).toBeTruthy();
    expect(within(results).getByRole('link', { name: '2 related Items' })).toBeTruthy();
    // The badges of the result row read English too (Item badges, moved into `messages.ts` with this bundle).
    expect(within(results).getByText('Model')).toBeTruthy();
    expect(within(results).getByText('Anomaly')).toBeTruthy();
    expect(within(results).getByText('Released')).toBeTruthy();
    expect(within(results).getByText('Verified')).toBeTruthy();
    expect(within(results).getByText('Open')).toBeTruthy();
    expect(screen.getByText('Indexing 40%')).toBeTruthy();
    expect(screen.getByText(/Interpreted direction:/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn off direction interpretation' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
    expect(hangulIn(document.body)).toEqual([]);
  });
  it('names the kind filter and the reset in English', async () => {
    const landing = mount('');
    expect(await screen.findByRole('link', { name: 'Model browser' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Event order search' }));
    expect(screen.getAllByText('Select or enter a MODULE/EVENT key')).toHaveLength(2);
    fireEvent.click(screen.getByRole('combobox', { name: 'Event A' }));
    expect(await screen.findByPlaceholderText('Enter an Event key')).toBeTruthy();
    expect(screen.getByRole('listbox', { name: 'Event keys' })).toBeTruthy();
    expect(hangulIn(document.body)).toEqual([]);
    landing.unmount();
    const { container } = mount();
    expect(await screen.findByText('100+ matches')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('combobox', { name: 'Kind' })).toBeTruthy();
    expect(hangulIn(document.body)).toEqual([]);
    expect(hangulIn(container)).toEqual([]);
  });
  it('says a failed search in English with a retry', async () => {
    const landing = mount('');
    expect(await screen.findByRole('link', { name: 'Model browser' })).toBeTruthy();
    landing.unmount();
    const failing = testAdapter({ session: () => viewer, menuQuery: async (req: MenuQuery) => (req.endpoint === 'logKnowledge.search' ? { ...ok(null), outcome: 'error' } : ok({ rows: [], total: 0 })) });
    window.history.replaceState(null, '', '/log/knowledge/search?q=STEP_PROCESS');
    const { container } = render(treeWith({ registry: searchRegistry, adapter: failing, ui: <KnowledgeSearch /> }));
    expect(await screen.findByText('Unable to load data')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(hangulIn(document.body)).toEqual([]);
    expect(hangulIn(container)).toEqual([]);
  });
  it('names the landing page and a single related Item in English', async () => {
    const single: KnowledgeSearchData = { ...searchData(), items: [{ ...item, relatedCount: 1 }] };
    const one = testAdapter({ session: () => viewer, menuQuery: async (req: MenuQuery) => (req.endpoint === 'logKnowledge.search' ? ok(single) : ok({ rows: [], total: 0 })) });
    window.history.replaceState(null, '', '/log/knowledge/search?q=STEP_PROCESS');
    const results = render(treeWith({ registry: searchRegistry, adapter: one, ui: <KnowledgeSearch /> }));
    expect(await screen.findByRole('link', { name: '1 related Item' })).toBeTruthy();
    expect(screen.getByText('Search released technical Items across models and software, with match reasons and Event order.')).toBeTruthy();
    expect(hangulIn(document.body)).toEqual([]);
    results.unmount();
    mount('');
    expect(await screen.findByRole('link', { name: 'Model browser' })).toBeTruthy();
    expect(screen.getByText('Browse knowledge by model.')).toBeTruthy();
    expect(hangulIn(document.body)).toEqual([]);
  });
});

describe('model browser in English mode (#3761)', () => {
  let kit: Kit;
  beforeEach(() => { kit = { queries: [], profile: () => profileOf() }; });
  it('names the columns, the search, the row action and the manager action in English', async () => {
    window.history.replaceState(null, '', '/log/knowledge/models?v=1');
    const { container } = render(<Providers adapter={makeAdapter(kit, () => admin)}><ModelExplore /></Providers>);
    expect(await screen.findByText('Alpha 100', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search model code or name' }).getAttribute('placeholder')).toBe('Search model code or name');
    for (const header of ['Model code', 'Model name', 'Maker', 'Process', 'Active SW', 'Common Items', 'Status', 'Last changed']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'New model' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open A-100 profile' })).toBeTruthy();
    expect(screen.getByText('Unclassified')).toBeTruthy();
    expect(screen.getAllByText('Active').length).toBeGreaterThan(0);
    expect(hangulIn(container)).toEqual([]);
  });
  it.each([
    { language: 'en', headers: ['Model code', 'Active SW', 'Common Items', 'Status'], widths: ['142px', '144px', '148px', '142px'] },
    { language: 'ko', headers: ['모델 코드', '활성 SW', '공통 Item', '상태'], widths: ['100px', '100px', '88px', '100px'] },
  ])('sets the initial Model Browser header widths in $language', async ({ language, headers, widths }) => {
    storedPreferences.clear();
    storedPreferences.set('platform:lang', language);
    window.history.replaceState(null, '', '/log/knowledge/models?v=1');
    render(<Providers adapter={makeAdapter(kit, () => admin)}><ModelExplore /></Providers>);
    await screen.findByText('Alpha 100', {}, { timeout: 8000 });
    expect(headers.map(name => screen.getByRole('columnheader', { name }).style.width)).toEqual(widths);
  });
  it.each([
    { language: 'en', status: 'Status', active: 'Active', inactive: 'Inactive', apply: 'Apply' },
    { language: 'ko', status: '상태', active: '활성', inactive: '비활성', apply: '적용' },
  ])('keeps the $language Active chip, editor and wire value', async ({ language, status, active, inactive, apply }) => {
    storedPreferences.set('platform:lang', language);
    window.history.replaceState(null, '', '/log/knowledge/models');
    render(<Providers adapter={makeAdapter(kit, () => admin)}><ModelExplore /></Providers>);
    expect(await screen.findByText('Alpha 100')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: status })).toBeTruthy();
    const chip = document.querySelector<HTMLElement>('[data-filter-body="active"]')!;
    const heading = language === 'en' ? status : active;
    expect(chip.textContent).toBe(`${heading}: ${active}`);
    expect(hiddenFilters()).toEqual(['active:in:true']);
    fireEvent.click(chip);
    const editor = document.querySelector<HTMLElement>('[data-filter-editor="active"]')!;
    expect(within(editor).getByText(heading, { selector: 'p' })).toBeTruthy();
    fireEvent.click(within(editor).getByLabelText(active));
    fireEvent.click(within(editor).getByLabelText(inactive));
    fireEvent.click(within(editor).getByRole('button', { name: apply }));
    await waitFor(() => expect(hiddenFilters()).toEqual(['active:in:false']));
    fireEvent.click(document.querySelector<HTMLElement>('[data-filter-body="active"]')!);
    const reopened = document.querySelector<HTMLElement>('[data-filter-editor="active"]')!;
    fireEvent.click(within(reopened).getByLabelText(inactive));
    fireEvent.click(within(reopened).getByLabelText(active));
    fireEvent.click(within(reopened).getByRole('button', { name: apply }));
    await waitFor(() => expect(hiddenFilters()).toEqual(['active:in:true']));
    await waitFor(() => expect(kit.queries.filter(q => q.endpoint === 'logKnowledge.exploreModels').at(-1)?.params).toMatchObject({ filters: [{ id: 'active', op: 'in', value: ['true'] }] }));
    if (language === 'en') expect(hangulIn(document.body)).toEqual([]);
  });
});

describe('model profile in English mode (#3761)', () => {
  let kit: Kit;
  beforeEach(() => { kit = { queries: [], profile: () => profileOf({ truncated: true, model: { ...profileOf().model, processes: [] } }) }; });
  it('names the sections, the summary, the SW table and the actions in English', async () => {
    window.history.replaceState(null, '', `/logDev/log-knowledge-model/${MODEL_ID}?v=1`);
    const { container } = render(<Providers adapter={makeAdapter(kit, () => admin)}><ModelProfile params={{ modelId: MODEL_ID }} /></Providers>);
    expect(await screen.findByRole('region', { name: 'Model summary' }, { timeout: 8000 })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Section navigation' });
    for (const label of ['Model summary', 'SW version', 'Model common Items', 'Top View']) expect(within(nav).getByRole('button', { name: label })).toBeTruthy();
    const summary = screen.getByRole('region', { name: 'Model summary' });
    for (const term of ['Model code', 'Maker', 'Process', 'Status', 'Created', 'Updated']) expect(within(summary).getByText(term)).toBeTruthy();
    expect(within(summary).getByText('No process')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'SW version list' })).toBeTruthy();
    for (const header of ['Version', 'Name', 'Technical Items', 'Status', 'Last modified']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    expect(screen.getByText('Showing the latest 500')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Add SW version' }).length).toBe(1);
    expect(screen.getByRole('link', { name: 'View model specification' })).toBeTruthy();
    expect(await screen.findByText('This model owns no Items')).toBeTruthy();
    expect(await screen.findByText('Not linked')).toBeTruthy();
    expect(screen.getByText('No Top View is linked')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Link Top View' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
  });
  it('names the not-found state in English', async () => {
    window.history.replaceState(null, '', '/logDev/log-knowledge-model/00000003-0000-4000-8000-00000000000f');
    const { container } = render(<Providers adapter={makeAdapter({ queries: [], profile: () => null }, () => viewer)}><ModelProfile params={{ modelId: '00000003-0000-4000-8000-00000000000f' }} /></Providers>);
    expect(await screen.findByText('Model not found', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByText('It was deleted, or the model ID in the address is wrong.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to model browser' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
  });
});

describe('catalog management in English mode (#3761)', () => {
  const session = admin;
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      if (req.endpoint === 'logKnowledge.models') return ok({ rows: [retiredModel, liveModel], total: 2 });
      if (req.endpoint === 'logKnowledge.vendors') return ok({ rows: [vendor, zetaVendor], total: 2 });
      return ok({ rows: [], total: 0 });
    },
  });
  const registry = knowledgeRegistry(['knowledge:catalog-manage'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION });
  function mount(search: string, catalogAdapter = adapter) {
    window.history.replaceState(null, '', `/log/knowledge/catalog?v=1${search}`);
    return render(treeWith({ registry, adapter: catalogAdapter, ui: <CatalogManagement />, slot: true, slotLabel: 'Detail panel' }));
  }
  it('names the tabs, the table, the search and the row action in English', async () => {
    const { container } = mount('&tab=model');
    expect(await screen.findByText('Beta 30', {}, { timeout: 8000 })).toBeTruthy();
    const tabs = screen.getByRole('tablist', { name: 'Catalog kinds' });
    for (const name of ['Maker', 'Process', 'Model', 'SW version']) expect(within(tabs).getByRole('tab', { name: new RegExp(name) })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Model list' })).toBeTruthy();
    for (const header of ['Code', 'Status', 'Name', 'Maker', 'Process', 'SW version', 'Modified']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New model' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit B-30' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View 2 SW versions of Beta 30' })).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search model code or name' }).getAttribute('placeholder')).toBe('Search model code or name');
    expect(hangulIn(container)).toEqual([]);
  });
  it('names the maker tab in English', async () => {
    const { container } = mount(`&tab=vendor`);
    expect(await screen.findByText('Alpha Semicap', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Maker list' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New maker' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
  });
  it('uses the plain Korean filter label after a count link to a Maker outside the bounded options', async () => {
    storedPreferences.set('platform:lang', 'ko');
    const boundedSize = 200;
    const boundedMakers = Array.from({ length: boundedSize }, (_, i) => ({
      ...vendor, id: `00000009-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Maker ${i}`,
    }));
    const boundedRead = vi.fn(() => ok({ rows: boundedMakers, total: boundedSize + 1 }));
    mount('&tab=vendor', testAdapter({
      session: () => session,
      menuQuery: async (req: MenuQuery) => {
        if (req.endpoint === 'logKnowledge.vendors') {
          if ((req.params as { pageSize: number }).pageSize === boundedSize) return boundedRead();
          return ok({ rows: [zetaVendor], total: boundedSize + 1 });
        }
        return ok({ rows: [], total: 0 });
      },
    }));

    fireEvent.click(await screen.findByRole('button', { name: 'Zeta Corp 모델 보기' }));
    await waitFor(() => expect(boundedRead).toHaveBeenCalled());
    expect(hiddenFilters()).toContain(`vendorId:in:${zetaVendor.id}`);
    const chip = document.querySelector<HTMLElement>('[data-filter-body="vendorId"]');
    expect(chip?.textContent).toBe('설비사: Zeta Corp');
  });
  it('opens the model filter and shows an inactive Maker in English', async () => {
    const { container } = mount('&tab=model');
    expect(await screen.findByText('Beta 30', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Model list' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New model' })).toBeTruthy();
    fireEvent.click(document.querySelector('[data-filter-body="vendorId"]') as HTMLElement);
    const editor = document.querySelector('[data-filter-editor="vendorId"]') as HTMLElement;
    expect(await within(editor).findByText('Zeta Corp (inactive)')).toBeTruthy();
    expect(within(editor).getByText('Alpha Semicap')).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
    expect(hangulIn(document.body)).toEqual([]);
  });
  it('names the new-row drawer and its fields in English', async () => {
    const { container } = mount('&tab=model&focus=new');
    const dialog = await screen.findByRole('dialog', {}, { timeout: 8000 });
    expect(within(dialog).getByText('New model')).toBeTruthy();
    expect(within(dialog).getByRole('combobox', { name: 'Maker' })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: /Code/ })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(within(dialog).getByText('Catalog')).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
    expect(hangulIn(document.body)).toEqual([]);
  });
  it('names an existing row drawer in English', async () => {
    const { container } = mount(`&tab=model&focus=${retiredModel.id}`);
    const dialog = await screen.findByRole('dialog', {}, { timeout: 8000 });
    expect(await within(dialog).findByRole('button', { name: 'Reactivate' }, { timeout: 8000 })).toBeTruthy();
    expect(within(dialog).getByText('Inactive model')).toBeTruthy();
    expect(within(dialog).getByRole('tab', { name: 'Info' })).toBeTruthy();
    expect(within(dialog).getByRole('tab', { name: 'SW version' })).toBeTruthy();
    expect(within(dialog).getByText('Left empty, the model is unclassified')).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
  });
  it('names the deactivation confirm of an active row in English', async () => {
    const { container } = mount(`&tab=model&focus=${liveModel.id}`);
    const dialog = await screen.findByRole('dialog', {}, { timeout: 8000 });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Deactivate' }, { timeout: 8000 }));
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText('Deactivate A-100?')).toBeTruthy();
    expect(within(ask).getByText(/Child rows are kept\. You can reactivate this row at any time\./)).toBeTruthy();
    expect(within(ask).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(within(ask).getByRole('button', { name: 'Deactivate' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
    expect(hangulIn(document.body)).toEqual([]);
  });
  it('asks in English before unsaved input is dropped, on close and on a tab switch', async () => {
    const first = mount('&tab=model&focus=new');
    const opened = await screen.findByRole('dialog', {}, { timeout: 8000 });
    fireEvent.change(within(opened).getByRole('textbox', { name: 'Name' }), { target: { value: 'Typed' } });
    fireEvent.click(within(opened).getByRole('button', { name: 'Cancel' }));
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText('Your unsaved input will be lost. Close?')).toBeTruthy();
    expect(within(ask).getByText('If you close, you cannot recover what you typed.')).toBeTruthy();
    expect(within(ask).getByRole('button', { name: 'Keep editing' })).toBeTruthy();
    expect(within(ask).getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(hangulIn(document.body)).toEqual([]);
    first.unmount();
    mount(`&tab=model&focus=${liveModel.id}`);
    const editing = await screen.findByRole('dialog', {}, { timeout: 8000 });
    fireEvent.change(await within(editing).findByRole('textbox', { name: 'Name' }), { target: { value: 'Typed' } });
    fireEvent.mouseDown(await within(editing).findByRole('tab', { name: 'SW version' }), { button: 0, ctrlKey: false });
    const tabAsk = await screen.findByRole('alertdialog');
    expect(within(tabAsk).getByText('Your unsaved input will be lost. Switch tabs?')).toBeTruthy();
    expect(within(tabAsk).getByRole('button', { name: 'Keep editing' })).toBeTruthy();
    expect(within(tabAsk).getByRole('button', { name: 'Switch' })).toBeTruthy();
    fireEvent.click(within(tabAsk).getByRole('button', { name: 'Keep editing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    const importAsk = await screen.findByRole('alertdialog');
    expect(within(importAsk).getByText('Your unsaved input will be lost. Go to import?')).toBeTruthy();
    expect(within(importAsk).getByRole('button', { name: 'Keep editing' })).toBeTruthy();
    expect(within(importAsk).getByRole('button', { name: 'Go to import' })).toBeTruthy();
    expect(hangulIn(document.body)).toEqual([]);
  });
});

describe('a language switch keeps what the pickers read (#3761)', () => {
  const session = admin;
  const registry = knowledgeRegistry(['knowledge:catalog-manage'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION });
  const paged = Array.from({ length: 120 }, (_, i) => ({ ...vendor, id: `00000009-0000-4000-8000-${String(i).padStart(12, '0')}`, code: `V${i}`, name: `Vendor ${i}` }));
  let reads: MenuQuery[];
  const adapter = testAdapter({ session: () => session, menuQuery: async (req: MenuQuery) => {
    reads.push(req);
    if (req.endpoint === 'logKnowledge.vendors') {
      const { page = 0, pageSize = 50 } = req.params as { page?: number; pageSize?: number };
      if (pageSize === 200) return ok({ rows: [vendor, zetaVendor], total: 2 });
      return ok({ rows: paged.slice(page * pageSize, (page + 1) * pageSize), total: paged.length });
    }
    return ok({ rows: [], total: 0 });
  } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider></I18nProvider>;
  beforeEach(() => { reads = []; });
  it('keeps the pages a picker loaded and reads nothing again', async () => {
    const { result } = renderHook(() => ({ picker: useOptionPicker(vendorsEndpoint), flip: useFlipLang() }), { wrapper });
    await waitFor(() => expect(result.current.picker.options).toHaveLength(50));
    act(() => result.current.picker.loadMore());
    await waitFor(() => expect(result.current.picker.options).toHaveLength(100));
    const before = reads.length;
    await act(async () => { result.current.flip(); });
    expect(result.current.picker.options).toHaveLength(100);
    expect(reads).toHaveLength(before);
  });
  it('derives the inactive suffix of a remembered name from the language now shown', async () => {
    const chosen = chosenIds([`vendorId:in:${zetaVendor.id}`]);
    const { result, rerender } = renderHook(({ outsidePage }) => {
      const options = useCatalogOptions({ vendors: true, processes: false, models: false });
      const { lang } = useI18n();
      // Once the chosen Maker is outside the bounded list, only the remembered row can name it.
      const visible = outsidePage ? { ...options, vendors: options.vendors.filter(option => option.value !== zetaVendor.id) } : options;
      const spec = filterSpecsFor('model', visible, chosen, options.labels, lang).vendorId;
      return { loaded: options.vendors.length, spec, flip: useFlipLang() };
    }, { wrapper, initialProps: { outsidePage: false } });
    await waitFor(() => expect(result.current.loaded).toBe(2));
    rerender({ outsidePage: true });
    const remembered = (label: string) => expect(result.current.spec).toMatchObject({ options: expect.arrayContaining([{ value: zetaVendor.id, label }]) });
    remembered('Zeta Corp (inactive)');
    act(() => result.current.flip());
    remembered('Zeta Corp (비활성)');
  });
});

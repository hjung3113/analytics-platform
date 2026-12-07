// @vitest-environment jsdom
/** English mode of bundle F (#3761): unified search, model browser, model profile and catalog management show English and no Hangul. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
import type { KnowledgeSearchData, KnowledgeSearchItem } from '../../endpoints';
import { CATALOG_MANAGE_PERMISSION } from '../../endpoints';
import CatalogManagement from '../CatalogManagement';
import ModelExplore from '../models/ModelExplore';
import ModelProfile from '../models/ModelProfile';
import { MODEL_ID, Providers, admin, makeAdapter, profileOf, type Kit } from '../models/test-support';
import KnowledgeSearch from '../search/KnowledgeSearch';
import { knowledgeRegistry, treeWith } from '../test-support';

// The badges of the item screens belong to bundle G (#3761): they still read Korean labels, so they are left out of this bundle's check.
vi.mock('../items/ItemBadges', () => ({ OwnerChip: () => null, TypeBadge: () => null, StateBadges: () => null }));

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
  function mount() {
    window.history.replaceState(null, '', '/log/knowledge/search?q=STEP_PROCESS%20before%20PROCESS_START');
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
    expect(screen.getByText('Indexing 40%')).toBeTruthy();
    expect(screen.getByText(/Interpreted direction:/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn off direction interpretation' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
    expect(hangulIn(document.body)).toEqual([]);
  });
  it('names the kind filter and the reset in English', async () => {
    const { container } = mount();
    expect(await screen.findByText('100+ matches')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('combobox', { name: 'Kind' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
  });
  it('says a failed search in English with a retry', async () => {
    const failing = testAdapter({ session: () => viewer, menuQuery: async (req: MenuQuery) => (req.endpoint === 'logKnowledge.search' ? { ...ok(null), outcome: 'error' } : ok({ rows: [], total: 0 })) });
    window.history.replaceState(null, '', '/log/knowledge/search?q=STEP_PROCESS');
    const { container } = render(treeWith({ registry: searchRegistry, adapter: failing, ui: <KnowledgeSearch /> }));
    expect(await screen.findByText('Search failed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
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
    for (const header of ['Model code', 'Model name', 'Vendor', 'Process', 'Active SW', 'Common Items', 'Status', 'Last changed']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'New model' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open A-100 profile' })).toBeTruthy();
    expect(screen.getByText('Unclassified')).toBeTruthy();
    expect(screen.getAllByText('Active').length).toBeGreaterThan(0);
    expect(hangulIn(container)).toEqual([]);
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
    for (const term of ['Model code', 'Vendor', 'Process', 'Status', 'Created', 'Updated']) expect(within(summary).getByText(term)).toBeTruthy();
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
      if (req.endpoint === 'logKnowledge.models') return ok({ rows: [retiredModel], total: 1 });
      if (req.endpoint === 'logKnowledge.vendors') return ok({ rows: [vendor], total: 1 });
      return ok({ rows: [], total: 0 });
    },
  });
  const registry = knowledgeRegistry(['knowledge:catalog-manage'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION });
  function mount(search: string) {
    window.history.replaceState(null, '', `/log/knowledge/catalog?v=1${search}`);
    return render(treeWith({ registry, adapter, ui: <CatalogManagement />, slot: true, slotLabel: 'Detail panel' }));
  }
  it('names the tabs, the table, the search and the row action in English', async () => {
    const { container } = mount('&tab=model');
    expect(await screen.findByText('Beta 30', {}, { timeout: 8000 })).toBeTruthy();
    const tabs = screen.getByRole('tablist', { name: 'Catalog kinds' });
    for (const name of ['Vendor', 'Process', 'Model', 'SW version']) expect(within(tabs).getByRole('tab', { name: new RegExp(name) })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Model list' })).toBeTruthy();
    for (const header of ['Code', 'Status', 'Name', 'Vendor', 'Process', 'SW version', 'Modified']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add model' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit B-30' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View 2 SW versions of Beta 30' })).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search model code or name' }).getAttribute('placeholder')).toBe('Search model code or name');
    expect(hangulIn(container)).toEqual([]);
  });
  it('names the vendor tab, where an inactive option reads so in English', async () => {
    const { container } = mount(`&tab=vendor`);
    expect(await screen.findByText('Alpha Semicap', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Vendor list' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add vendor' })).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
  });
  it('names the new-row drawer, its fields and its deactivation question in English', async () => {
    const { container } = mount('&tab=model&focus=new');
    const dialog = await screen.findByRole('dialog', {}, { timeout: 8000 });
    expect(within(dialog).getByText('Add model')).toBeTruthy();
    expect(within(dialog).getByRole('combobox', { name: 'Vendor' })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: /Code/ })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(within(dialog).getByText('Catalog')).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
    expect(hangulIn(document.body)).toEqual([]);
  });
  it('names an existing row drawer and the deactivation confirm in English', async () => {
    const { container } = mount(`&tab=model&focus=${retiredModel.id}`);
    const dialog = await screen.findByRole('dialog', {}, { timeout: 8000 });
    expect(await within(dialog).findByRole('button', { name: 'Reactivate' }, { timeout: 8000 })).toBeTruthy();
    expect(within(dialog).getByText('Inactive model')).toBeTruthy();
    expect(within(dialog).getByRole('tab', { name: 'Info' })).toBeTruthy();
    expect(within(dialog).getByRole('tab', { name: 'SW version' })).toBeTruthy();
    expect(within(dialog).getByText('Left empty, the model is unclassified')).toBeTruthy();
    expect(hangulIn(container)).toEqual([]);
  });
});

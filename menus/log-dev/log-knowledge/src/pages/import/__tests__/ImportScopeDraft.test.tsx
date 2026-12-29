// @vitest-environment jsdom
// The import draft belongs to its Scope (#4757): a visit under another Scope neither shows nor drops it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION } from '../../../endpoints';
import CatalogManagement from '../../CatalogManagement';
import { knowledgeRegistry, mountWith } from '../../test-support';
import { clearDraft, clearStaleDraft, readDraft, writeDraft, type ImportDraft } from '../importDraft';

const registry = knowledgeRegistry(['knowledge:catalog-manage'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION });
const signedIn = () => testSession(['knowledge:catalog-manage', 'platform:view'], { user: { id: 'admin' } });
const adapter = testAdapter({
  session: () => session,
  menuQuery: async () => ({ outcome: 'ok', data: { rows: [], total: 0 }, assessments: [], trust: null, correlationId: 'fixture' }) as unknown as ApiResponse<never>,
  menuAction: async () => ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'fixture' }) as ActionResponse<never>,
});
let session = signedIn();
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30_000 });
let restore = () => {};
beforeEach(() => { session = signedIn(); clearDraft(); restore = stubCompactTableGeometry(); });
afterEach(() => { cleanup(); restore(); });

const cells = () => within(screen.getByRole('table', { name: '붙여넣을 목록' })).getAllByRole<HTMLInputElement>('textbox').map(cell => cell.value);
async function openImport(scopeId: string) {
  cleanup();
  window.history.replaceState(null, '', `/log/knowledge/catalog?v=1&tab=model&scopeId=${scopeId}`);
  mountWith({ registry, adapter, ui: <CatalogManagement /> });
  fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
  await screen.findByRole('textbox', { name: '1 · 설비사명' }, slow);
}
function fill(text: string) {
  fireEvent.paste(screen.getByRole('textbox', { name: '1 · 설비사명' }), { clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') } });
}

describe('the import screen', () => {
  it('gives each Scope its own rows back after a visit under the other', async () => {
    await openImport('MEM');
    fill('A\t\tB');
    await waitFor(() => expect(cells()).toEqual(['A', '', 'B']));
    await openImport('XIA');
    expect(cells()).toEqual(['', '', '']);
    fill('C\t\tD');
    await waitFor(() => expect(cells()).toEqual(['C', '', 'D']));
    await openImport('MEM');
    expect(cells()).toEqual(['A', '', 'B']);
    await openImport('XIA');
    expect(cells()).toEqual(['C', '', 'D']);
  });

  it('swaps the rows when the Scope changes while it is open', async () => {
    await openImport('MEM');
    fill('A\t\tB');
    await waitFor(() => expect(cells()).toEqual(['A', '', 'B']));
    const visit = (scopeId: string) => act(() => {
      window.history.pushState(null, '', `/log/knowledge/catalog?v=1&tab=model&scopeId=${scopeId}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    visit('XIA');
    await waitFor(() => expect(cells()).toEqual(['', '', '']), slow);
    visit('MEM');
    await waitFor(() => expect(cells()).toEqual(['A', '', 'B']), slow);
  });

  it('leaving for good drops the rows of its own Scope only', async () => {
    await openImport('MEM');
    fill('A\t\tB');
    await openImport('XIA');
    fill('C\t\tD');
    await waitFor(() => expect(cells()).toEqual(['C', '', 'D']));
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    fireEvent.click(await screen.findByRole('button', { name: '그만두기' }, slow));
    await waitFor(() => expect(screen.queryByRole('table', { name: '붙여넣을 목록' })).toBeNull(), slow);
    await openImport('XIA');
    expect(cells()).toEqual(['', '', '']);
    await openImport('MEM');
    expect(cells()).toEqual(['A', '', 'B']);
  });
});

describe('the draft store', () => {
  const draft = (text: string): ImportDraft => ({ rows: [[text]], file: null, jobId: null });
  const ownerOf = (scopeId: string | null, over: { session?: typeof session; revision?: number } = {}) => ({ adapter, session, revision: 0, scopeId, ...over });

  it('clears one Scope and keeps the other', () => {
    writeDraft(ownerOf('MEM'), draft('A'));
    writeDraft(ownerOf(null), draft('N'));
    clearDraft(ownerOf(null));
    expect([readDraft(ownerOf('MEM')), readDraft(ownerOf(null))]).toEqual([draft('A'), null]);
  });

  it.each([
    ['another session', () => ({ session: signedIn() })],
    ['another revision', () => ({ revision: 1 })],
  ])('drops the drafts of every Scope for %s, on a visit and on a write', (_name, next) => {
    const later = next();
    for (const arrive of [clearStaleDraft, (owner: ReturnType<typeof ownerOf>) => { writeDraft(owner, draft('new')); }]) {
      clearDraft();
      writeDraft(ownerOf('MEM'), draft('A'));
      writeDraft(ownerOf('XIA'), draft('B'));
      expect(readDraft(ownerOf('MEM', later))).toBeNull();
      arrive(ownerOf('KOR', later));
      expect([readDraft(ownerOf('MEM')), readDraft(ownerOf('XIA')), readDraft(ownerOf('MEM', later))]).toEqual([null, null, null]);
    }
  });
});

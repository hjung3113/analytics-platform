import { expect, it, vi } from 'vitest';
import { HierarchyFailure, type HierarchyNode, type HierarchySource } from '@ap/contracts';
import { settleQueries } from '@ap/kernel/testing';
import { childrenKey, HierarchyNavState, searchKey } from '../hierarchyState';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it('a refused branch retires overlapping search and deeper ancestor answers', async () => {
  const vendor: HierarchyNode = { id: 'vendor', label: 'Vendor', kind: 'fixture', hasChildren: true };
  const process: HierarchyNode = { ...vendor, id: 'process', label: 'Process', parentId: vendor.id };
  const model: HierarchyNode = { ...vendor, id: 'model', label: 'Model', parentId: process.id };
  const version: HierarchyNode = { ...vendor, id: 'version', label: 'Version', parentId: model.id, hasChildren: false };
  const allowed: HierarchyNode = { ...version, id: 'allowed', label: 'Other branch', parentId: 'other' };
  const latePath = deferred<HierarchyNode[]>();
  const lateSearch = deferred<{ nodes: HierarchyNode[] }>();
  const resolveAncestors = vi.fn<HierarchySource['resolveAncestors']>()
    .mockResolvedValueOnce([vendor, process, model])
    .mockResolvedValueOnce([{ ...vendor, id: 'other' }])
    .mockReturnValueOnce(latePath.promise);
  const searchNodes = vi.fn<NonNullable<HierarchySource['searchNodes']>>()
    .mockResolvedValueOnce({ nodes: [version, allowed], nextCursor: 'next' })
    .mockReturnValueOnce(lateSearch.promise);
  const listChildren = vi.fn<HierarchySource['listChildren']>()
    .mockResolvedValueOnce({ nodes: [process] })
    .mockRejectedValueOnce(new HierarchyFailure('deleted'));
  const source = { listChildren, resolveAncestors, searchNodes };
  const state = new HierarchyNavState('fixture');
  const branch = childrenKey(vendor.id);
  const search = searchKey('fixture');
  state.bindSource(source);
  state.loadPage(source, branch, vendor.id, null, 10);
  state.loadPage(source, search, null, 'fixture', 10);
  state.loadAncestors(source, version.id);
  state.loadAncestors(source, allowed.id);
  await settleQueries();

  state.refresh('retain');
  state.loadAncestors(source, version.id);
  state.loadPage(source, search, null, 'fixture', 10);
  state.loadPage(source, branch, vendor.id, null, 10);
  await settleQueries();

  expect(resolveAncestors.mock.calls[2]?.[1]?.aborted).toBe(true);
  expect(searchNodes.mock.calls[1]?.[0].signal?.aborted).toBe(true);
  latePath.resolve([vendor, process, model]);
  lateSearch.resolve({ nodes: [version] });
  await settleQueries();
  expect(state.read().ancestors[version.id]).toBeUndefined();
  expect(state.read().pages[search]?.value).toEqual({ nodes: [allowed] });
});

it('a branch refusal withholds a cached search result whose ancestry was never confirmed', async () => {
  const refused: HierarchyNode = { id: 'refused', label: 'Refused branch', kind: 'fixture', hasChildren: true };
  const outside = { ...refused, id: 'outside', label: 'Outside branch' };
  const known = { ...outside, id: 'known', label: 'Confirmed hit', parentId: outside.id, hasChildren: false };
  const missingParent = { ...refused, id: 'constructor', parentId: refused.id };
  const unresolved = { ...known, id: '__proto__', label: 'Unresolved hit', parentId: missingParent.id };
  const latePath = deferred<HierarchyNode[]>();
  const lateSearch = deferred<{ nodes: HierarchyNode[] }>();
  const replacement = deferred<{ nodes: HierarchyNode[]; nextCursor?: string }>();
  const source = {
    listChildren: vi.fn<HierarchySource['listChildren']>()
      .mockResolvedValueOnce({ nodes: [refused, outside] })
      .mockRejectedValueOnce(new HierarchyFailure('deleted')),
    resolveAncestors: vi.fn<HierarchySource['resolveAncestors']>().mockReturnValue(latePath.promise),
    searchNodes: vi.fn<NonNullable<HierarchySource['searchNodes']>>()
      .mockResolvedValueOnce({ nodes: [unresolved, known], nextCursor: 'next' })
      .mockReturnValueOnce(lateSearch.promise)
      .mockReturnValueOnce(replacement.promise)
      .mockResolvedValueOnce({ nodes: [] }),
  };
  const state = new HierarchyNavState('fixture');
  const search = searchKey('fixture');
  state.bindSource(source);
  state.loadPage(source, childrenKey(null), null, null, 10);
  state.loadPage(source, search, null, 'fixture', 10);
  state.loadAncestors(source, unresolved.id);
  await settleQueries();
  state.retain(new Set());
  expect(source.resolveAncestors.mock.calls[0]?.[1]?.aborted).toBe(true);

  state.loadPage(source, search, null, 'fixture', 10, true);
  state.loadPage(source, childrenKey(refused.id), refused.id, null, 10);
  await settleQueries();
  expect(source.searchNodes.mock.calls[1]?.[0]).toMatchObject({ cursor: 'next', signal: { aborted: true } });
  expect(state.read().pages[search]?.value).toEqual({ nodes: [known] });
  state.loadPage(source, search, null, 'fixture', 10);
  await settleQueries();
  expect(source.searchNodes.mock.calls[2]?.[0].cursor).toBeUndefined();
  latePath.resolve([refused, missingParent]);
  lateSearch.resolve({ nodes: [{ ...unresolved, label: 'Late hit' }] });
  await settleQueries();
  expect(state.read().ancestors[unresolved.id]).toBeUndefined();
  expect(state.read().pages[search]?.value).toEqual({ nodes: [known] });
  replacement.resolve({ nodes: [known], nextCursor: 'next' });
  await settleQueries();
  state.loadPage(source, search, null, 'fixture', 10, true);
  await settleQueries();
  expect(source.searchNodes.mock.calls[3]?.[0].cursor).toBe('next');
  expect(state.read().pages[search]).toEqual({ status: 'ready', value: { nodes: [known] } });
});

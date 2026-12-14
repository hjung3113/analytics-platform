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
  await settleQueries();

  state.refresh('retain');
  state.loadAncestors(source, version.id);
  state.loadPage(source, search, null, 'fixture', 10);
  state.loadPage(source, branch, vendor.id, null, 10);
  await settleQueries();

  expect(resolveAncestors.mock.calls[1]?.[1]?.aborted).toBe(true);
  expect(searchNodes.mock.calls[1]?.[0].signal?.aborted).toBe(true);
  latePath.resolve([vendor, process, model]);
  lateSearch.resolve({ nodes: [version] });
  await settleQueries();
  expect(state.read().ancestors[version.id]).toBeUndefined();
  expect(state.read().pages[search]?.value).toEqual({ nodes: [allowed] });
});

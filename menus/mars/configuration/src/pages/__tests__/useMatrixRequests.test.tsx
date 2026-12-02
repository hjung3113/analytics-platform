// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TREE_WINDOW, type PivotParams } from '../../endpoints';
import { requestOf } from '../target-state';
import { useMatrixRequests } from '../useMatrixRequests';

const params = (q = ''): PivotParams => ({ mode: 'all', asOf: 'latest', status: 'review', q, coreOnly: false, levels: ['module'], filters: [] });
let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useMatrixRequests>;
const renders: ReturnType<typeof useMatrixRequests>[] = [];
function Probe({ value, conditions }: { value: PivotParams; conditions: string }) {
  current = useMatrixRequests(value, conditions);
  renders.push(current);
  return null;
}
const render = (value: PivotParams, conditions: string) => act(() => root.render(<Probe value={value} conditions={conditions} />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  renders.length = 0;
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('The matrix requests and their identities', () => {
  it('gives each query its whole request: the tree request and its identity carry the row window, the pivot request does not', () => {
    const page = params();
    render(page, 'a');
    expect(current.treeParams).toEqual({ ...page, expanded: [], offset: 0, limit: TREE_WINDOW });
    // The identities are those of the very objects the queries are called with.
    expect(current.request).toEqual({ tree: requestOf(current.treeParams), pivot: requestOf(page) });
    const first = current;

    act(() => current.setWindow(window => ({ expanded: window.expanded, offset: 80 })));
    expect(current.treeParams).toEqual({ ...page, expanded: [], offset: 80, limit: TREE_WINDOW });
    expect(current.request.tree).toBe(requestOf(current.treeParams));
    expect(current.request.tree).not.toBe(first.request.tree);
    expect(current.request.pivot).toBe(first.request.pivot);

    act(() => current.setWindow({ expanded: ['PM1'], offset: 80 }));
    expect(current.treeParams).toMatchObject({ expanded: ['PM1'], offset: 80 });
    expect(current.request.tree).toBe(requestOf(current.treeParams));

    // A render that changes nothing keeps the objects: the matrix's dispatch effect does not run again.
    const moved = current;
    render(page, 'a');
    expect(current.treeParams).toBe(moved.treeParams);
    expect(current.request).toBe(moved.request);
  });

  it('starts the window over in the render that changes the conditions, and ignores a matrix of the earlier conditions', () => {
    render(params(), 'a');
    act(() => current.setWindow({ expanded: ['PM1'], offset: 160 }));
    const earlier = current;
    renders.length = 0;

    const searched = params('pump');
    render(searched, 'b');
    // No render of the new conditions asks the earlier window.
    expect(renders.map(({ treeParams }) => [treeParams.q, treeParams.expanded, treeParams.offset])).toEqual(renders.map(() => ['pump', [], 0]));
    expect(current.request).toEqual({ tree: requestOf({ ...searched, expanded: [], offset: 0, limit: TREE_WINDOW }), pivot: requestOf(searched) });

    act(() => current.setWindow(window => ({ expanded: window.expanded, offset: 80 })));
    expect(current.treeParams).toMatchObject({ q: 'pump', expanded: [], offset: 80 });
    // A reply to the earlier conditions' matrix lands late: it neither moves this window nor starts it over.
    act(() => earlier.setWindow({ expanded: ['PM2'], offset: 240 }));
    act(() => earlier.setWindow(window => ({ expanded: window.expanded, offset: 0 })));
    expect(current.treeParams).toMatchObject({ q: 'pump', expanded: [], offset: 80 });

    // Back under the first conditions the window starts over too: it is not kept per conditions.
    render(params(), 'a');
    expect(current.treeParams).toMatchObject({ q: '', expanded: [], offset: 0 });
  });
});

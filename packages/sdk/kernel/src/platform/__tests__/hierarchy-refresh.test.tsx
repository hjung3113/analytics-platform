import type { ApiResponse } from '@ap/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { createHierarchyRefresh } from '../hierarchy-refresh';

afterEach(() => vi.unstubAllGlobals());

const target = { menuId: 'home', isCurrentGeneration: () => true };
const forbidden: ApiResponse<never> = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' };

it('withholds the owning sidebar snapshot before the reader can publish an accepted refusal', () => {
  const refresh = createHierarchyRefresh();
  let names: string[] = ['previous name'];
  const seen = vi.fn();
  refresh.subscribe(event => {
    if (event.reason === 'screen-refusal' && event.menuId === 'home') names = [];
  });
  refresh.subscribe(seen);
  expect(refresh.accept(forbidden, target)).toBe(true);
  expect(names).toEqual([]);
  expect(seen).toHaveBeenCalledExactlyOnceWith({ reason: 'screen-refusal', menuId: 'home' });
});

it('drops an unobserved refusal and keeps delivering when a listener throws', () => {
  const refresh = createHierarchyRefresh();
  expect(refresh.accept(forbidden, target)).toBe(false);
  const report = vi.fn();
  vi.stubGlobal('reportError', report);
  const failure = new Error('unmounted subscriber');
  const broken = refresh.subscribe(() => { throw failure; });
  const seen = vi.fn();
  refresh.subscribe(seen);
  expect(seen).not.toHaveBeenCalled();
  expect(refresh.accept(forbidden, undefined)).toBe(false);
  expect(refresh.accept(forbidden, { ...target, isCurrentGeneration: () => false })).toBe(false);
  expect(refresh.accept({ ...forbidden, outcome: 'error', message: 'unavailable' }, target)).toBe(false);
  expect(seen).not.toHaveBeenCalled();
  expect(refresh.accept(forbidden, target)).toBe(true);
  expect(seen).toHaveBeenCalledExactlyOnceWith({ reason: 'screen-refusal', menuId: 'home' });
  expect(report).toHaveBeenCalledExactlyOnceWith(failure);
  broken();
});

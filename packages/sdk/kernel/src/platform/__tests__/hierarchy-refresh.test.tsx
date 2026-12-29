import type { ApiResponse } from '@ap/contracts';
import { expect, it, vi } from 'vitest';
import { createHierarchyRefresh } from '../hierarchy-refresh';

const forbidden: ApiResponse<never> = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' };

it('withholds the owning sidebar snapshot before the reader can publish an accepted refusal', () => {
  const refresh = createHierarchyRefresh();
  let names: string[] = ['previous name'];
  const seen = vi.fn();
  refresh.subscribe(event => {
    if (event.reason === 'screen-refusal' && event.menuId === 'home') names = [];
  });
  refresh.subscribe(seen);
  expect(refresh.accept(forbidden, 'home')).toBe(true);
  expect(names).toEqual([]);
  expect(seen).toHaveBeenCalledExactlyOnceWith({ reason: 'screen-refusal', menuId: 'home' });
});

it('drops an unobserved refusal and keeps delivering when a listener throws', () => {
  const refresh = createHierarchyRefresh();
  expect(refresh.accept(forbidden, 'home')).toBe(false);
  const broken = refresh.subscribe(() => { throw new Error('unmounted subscriber'); });
  const seen = vi.fn();
  refresh.subscribe(seen);
  expect(seen).not.toHaveBeenCalled();
  expect(refresh.accept(forbidden, undefined)).toBe(false);
  expect(refresh.accept({ ...forbidden, outcome: 'error', message: 'unavailable' }, 'home')).toBe(false);
  expect(seen).not.toHaveBeenCalled();
  expect(refresh.accept(forbidden, 'home')).toBe(true);
  expect(seen).toHaveBeenCalledExactlyOnceWith({ reason: 'screen-refusal', menuId: 'home' });
  broken();
});

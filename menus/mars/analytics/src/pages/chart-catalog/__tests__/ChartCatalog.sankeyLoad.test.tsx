// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Activity } from 'lucide-react';
import { groupId, menuPermission, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../../../index';
import { TEST_AXES } from '../../../test-axes';
import ChartCatalog from '../ChartCatalog';

await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
/** The download of the sample module fails while this is set. */
const network = vi.hoisted(() => ({ down: true }));
vi.mock('../SankeySample', () => ({
  get default() {
    if (network.down) throw new TypeError('Failed to fetch dynamically imported module: /SankeySample.js');
    return ({ height }: { height: number }) => <p>sample {height > 0 ? 'drawn' : ''}</p>;
  },
}));

const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '분석 목적', en: 'Analysis purpose' }, permission: menuPermission('analytics:view'), homeMenuId: 'productivity-overview' }],
  groups: [{ id: groupId('analytics'), label: { ko: '분석', en: 'Analytics' }, icon: Activity, space: spaceId('mars') }], menus: manifests,
});
const session = testSession(['analytics:view', 'platform:view']);
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('keeps a failed sample load inside its tab, with a retry, and the other kinds usable', async () => {
  window.history.replaceState(null, '', '/analytics/chart-catalog?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&kind=sankey');
  const adapter = testAdapter({ session: () => session });
  render(<I18nProvider><PlatformProvider equipmentAxes={TEST_AXES} adapter={adapter} registry={registry}><ChartCatalog /></PlatformProvider></I18nProvider>);
  const panel = () => screen.getByRole('tabpanel');
  const alert = await waitFor(() => within(panel()).getByRole('alert'));
  expect(alert).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole('tab', { name: /^히스토그램 / }), { button: 0 });
  expect(await screen.findByRole('img', { name: '분포 · PM2 · Pump' })).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole('tab', { name: /^생키 / }), { button: 0 });
  const retry = await within(panel()).findByRole('button', { name: '다시 시도' });
  network.down = false;
  fireEvent.click(retry);
  expect(await screen.findByText('sample drawn')).toBeTruthy();
  expect(within(panel()).queryByRole('alert')).toBeNull();
});

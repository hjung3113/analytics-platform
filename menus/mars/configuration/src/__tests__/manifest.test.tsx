// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { contextCapabilities, groupId, menuPermission, spaceId } from '@ap/contracts';
import { LEGACY_EQUIPMENT_KEY, PAGE_KEYS, SAVED_VIEW_SUPPORT } from '../endpoints';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { createFakeSavedViewStore, settleQueries, testAdapter, testSavedView, testSession, testSpace, useSavedViews, type SavedViews } from '@ap/kernel/testing';
import { configurationPanels } from '../panels';
import { manifests } from '../index';
const EXPECTED_CONTEXT = {
  time: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply', selection: 'apply',
} as const;
const EXPECTED_TARGET_KEYS = ['roomNames', 'line', 'prcGroup', 'condition', 'selection'] as const;
const EXPECTED_CONTEXT_KEYS = ['time', 'roomNames', 'line', 'prcGroup', 'condition', 'selection'] as const;

describe('Configuration manifest and saved-view schema (#3485)', () => {
  it('declares the HW Time Context capabilities and required target keys without menu-owned equipment', () => {
    const [menu] = manifests;
    expect(menu.context).toEqual(contextCapabilities(EXPECTED_CONTEXT));
    expect(menu.query).toMatchObject({ mode: 'apply', required: { anyContext: EXPECTED_TARGET_KEYS } });
    expect(SAVED_VIEW_SUPPORT.menuSchemaVersion).toBe(2);
    expect(SAVED_VIEW_SUPPORT.contextKeys).toEqual(EXPECTED_CONTEXT_KEYS);
    // Declared only so the screen's always-invalid rule reads it and recovery drops it from old links; no condition, panel or view carries it.
    expect(PAGE_KEYS.filter(key => key === 'equipment')).toEqual([LEGACY_EQUIPMENT_KEY]);
    expect(menu.pageKeys).toContain(LEGACY_EQUIPMENT_KEY);
    for (const panel of Object.values(configurationPanels)) {
      expect(panel.queryInputs.context).toEqual(EXPECTED_CONTEXT_KEYS);
      expect(panel.queryInputs.page?.map(input => input.key) ?? []).not.toContain('equipment');
    }
  });

  it('binds lent HW Time trend selection directly to Context and omits equipmentLabels display', () => {
    const binding = manifests[0].lentPanels?.[0];
    expect(binding?.context?.selection).toEqual({ kind: 'context', key: 'selection' });
    expect(binding?.display).toBeUndefined();
  });

  describe('v1 saved view rejection through kernel restore', () => {
    let host: HTMLDivElement;
    let root: Root;
    beforeEach(() => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      window.history.replaceState(null, '', '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00');
      host = document.createElement('div');
      document.body.append(host);
      root = createRoot(host);
    });
    afterEach(() => {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    });

    it('refuses a v1 Configuration menu-view as stale-schema', async () => {
      const legacy = testSavedView({
        id: 'cfg-v1-legacy', kind: 'menu-view', menuId: 'configuration', menuSchemaVersion: 1,
        context: { from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' },
        page: [['equipment', 'EQ01,EQ02'], ['mode', 'reference'], ['ref', 'EQ01']],
        chartOptions: {}, layout: null, panels: null,
      });
      const registry = createRegistry({
        permissions: [menuPermission('analytics:view')],
        spaces: [testSpace({ homeMenuId: 'configuration' })],
        groups: [{ id: groupId('configuration'), space: spaceId('mars'), label: { ko: '설정', en: 'Configuration' }, icon: Settings }],
        menus: manifests,
      });
      const session = testSession(['analytics:view']);
      const adapter = testAdapter({ session: () => session });
      const savedViews = createFakeSavedViewStore([legacy]);
      let views!: SavedViews;
      function Probe() { views = useSavedViews(); return null; }
      await act(async () => {
        root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} savedViews={savedViews}><Probe /></PlatformProvider></I18nProvider>);
      });
      await settleQueries();
      let outcome: unknown;
      await act(async () => { outcome = await views.select(legacy.id); });
      expect(outcome).toEqual({ ok: false, reason: 'stale-schema' });
    });
  });
});

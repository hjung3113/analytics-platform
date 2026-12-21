import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { type ReactNode } from 'react';
import { vi } from 'vitest';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import { PanelWorkspace } from '../../PanelWorkspace';
import { applyCommand } from '../../state/commands';
import { initializedWorkspace } from '../../state/read';
import { allPanels, presets } from '../test-support';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: 'Overview', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

export function ScopeProviders({ children }: { children: ReactNode }) {
  return <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider></I18nProvider>;
}

export function ScopedPane({ scope, name }: { scope: string; name: string }) {
  return <section aria-label={name}>
    <PanelWorkspace panels={allPanels.slice(0, 2)} presets={presets} initialPreset="base" initialMode="fit"
      label={{ ko: `${name} workspace`, en: `${name} workspace` }} persistKey="scope-interleaving" persistenceScope={scope} />
  </section>;
}

export function editedFit(hidden?: string) {
  const spec = { panelIds: ['a', 'b'], primaryId: 'a', presets, initialPreset: 'base' };
  const ctx = { spec, viewport: null };
  const state = applyCommand(initializedWorkspace(ctx, { mode: 'fit' }), { type: 'preset', id: 'edited' }, ctx);
  return hidden === undefined ? state : applyCommand(state, { type: 'hide', panelId: hidden }, ctx);
}

export function sizeScopedPanes() {
  const observer = installResizeObserver();
  observer.resize(1200, 650);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(650);
  return observer.restore;
}

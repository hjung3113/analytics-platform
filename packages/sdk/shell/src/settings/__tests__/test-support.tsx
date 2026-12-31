import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import type { ReactNode } from 'react';
import { groupId, spaceId, type JsonValue, type MenuPermission, type Permission, type PlatformAdapter } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, type Registry } from '@ap/kernel';
import { noContext, testAdapter, testScreen, testSession, testSpace } from '@ap/kernel/testing';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@ap/ui';
import { AppShell } from '../../frame/AppShell';
import { MotionPreferenceHost } from '../../frame/MotionPreference';
import { ThemePreferenceHost } from '../../frame/ThemePreference';
import { SettingsMenuItem } from '../SettingsMenuItem';
import { SettingsWindowHost } from '../SettingsWindowHost';

const menu = (id: string, primary = false, extra: { chartKeys?: true; permission?: Permission } = {}) => ({
  id, path: `/${id}`, pageKeys: ['q'], group: groupId('g'), primary, label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House, component: testScreen,
  permission: 'platform:view' as Permission, requiresScope: false, context: noContext, pageType: 'catalog' as const, features: { export: false, savedView: false, annotate: false, compare: false }, ...extra,
});
export const registryWith = (second: { chartKeys?: true; permission?: Permission } = {}, permissions: readonly MenuPermission[] = []) => createRegistry({
  spaces: [testSpace({ id: spaceId('mars'), homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [menu('first', true), menu('second', false, second)],
  permissions,
});
export const registry = registryWith();
export const OPEN = '/first?v=1&q=x&personal-settings=1';

/** One account on a server. `refuse` makes every save fail, `readFails` every read. */
export function server(values: Record<string, JsonValue> = {}, permissions: readonly Permission[] = ['platform:view']) {
  const session = testSession([...permissions], { user: { id: 'u1', name: 'u1' } });
  const control = { values, refuse: false, readFails: false, gate: null as Promise<void> | null, patches: [] as { set?: Readonly<Record<string, JsonValue>> }[] };
  const answer = (ok: boolean) => ({ outcome: ok ? 'ok' as const : 'error' as const, data: ok ? { values: { ...control.values }, importedAt: '2026-11-01T00:00:00Z' } : null, assessments: [], trust: null, correlationId: 'c' });
  const adapter: PlatformAdapter = testAdapter({
    session: () => session,
    readPreferences: async () => { await control.gate; return answer(!control.readFails); },
    patchPreferences: async patch => {
      control.patches.push(patch);
      if (control.refuse) return answer(false);
      control.values = { ...control.values, ...patch.set };
      return answer(true);
    },
  });
  return { adapter, control };
}

/** The window as `AppShell` holds it, over a profile menu and whatever else the test covers. */
export const app = (adapter: PlatformAdapter, { account = true, registry: customRegistry = registry, children }: { account?: boolean; registry?: Registry; children?: ReactNode } = {}) => <I18nProvider>
  <PlatformProvider registry={customRegistry} adapter={adapter} serverPreferences={account}>
    <MotionPreferenceHost /><ThemePreferenceHost />
    <SettingsWindowHost>
      <DropdownMenu><DropdownMenuTrigger asChild><button type="button" data-settings-opener>profile</button></DropdownMenuTrigger><DropdownMenuContent><SettingsMenuItem /></DropdownMenuContent></DropdownMenu>
      {children}
    </SettingsWindowHost>
  </PlatformProvider>
</I18nProvider>;

/** The whole shell, which holds the window itself. */
export const inShell = (adapter: PlatformAdapter, children: ReactNode) => <I18nProvider>
  <PlatformProvider registry={registry} adapter={adapter} serverPreferences><AppShell>{children}</AppShell></PlatformProvider>
</I18nProvider>;

/** jsdom runs a history move as chained zero-delay timers. */
export const settle = (move: () => void = () => {}) => act(async () => { move(); for (let hop = 0; hop < 8; hop++) await new Promise(done => setTimeout(done, 0)); });
export const page = () => screen.getByRole('dialog', { name: /개인 설정|Personal settings/ });
export const item = (name: string) => within(page()).getByRole('region', { name });
export const loaded = () => waitFor(() => item('화면 테마'));
export const choose = (name: string) => settle(() => { fireEvent.click(within(page()).getByRole('radio', { name })); });
export const press = (name: string, within_: HTMLElement = page()) => settle(() => { fireEvent.click(within(within_).getByRole('button', { name })); });
export function checked(group: string) {
  const radio = within(within(page()).getByRole('radiogroup', { name: group })).getAllByRole('radio').find(option => option.getAttribute('aria-checked') === 'true');
  return (radio?.closest('label') ?? radio)?.textContent;
}
/** Another tab or computer changed the account; the tab that comes back into focus reads it. */
export const changeElsewhere = async (control: { values: Record<string, JsonValue> }, values: Record<string, JsonValue>) => {
  control.values = { ...control.values, ...values };
  await settle(() => { document.dispatchEvent(new Event('visibilitychange')); });
};

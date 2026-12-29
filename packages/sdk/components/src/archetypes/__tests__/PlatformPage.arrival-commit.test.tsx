import { act, cleanup, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, expect, it } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, usePlatform } from '@ap/kernel';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { groupId } from '@ap/contracts';
import { PlatformPage } from '../PlatformPage';

const group = groupId('arrival');
const space = testSpace({ homeMenuId: 'arrival' });
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label: { en: 'Arrival', ko: 'Arrival' }, icon: House, space: space.id }],
  menus: [testMenu({ id: 'arrival', group, path: '/arrival', primary: true, permission: 'platform:view', context: noContext, pageKeys: ['tab'] })],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
afterEach(cleanup);

it('focuses the new registered target on an explicit arrival within the mounted page', () => {
  let navigate: ReturnType<typeof usePlatform>['navigate'];
  function Page() {
    const platform = usePlatform();
    navigate = platform.navigate;
    const tab = platform.pageParam('tab');
    return <PlatformPage arrivalTarget={() => screen.queryByRole('button', { name: tab ?? 'first' })}>
      <button type="button">first</button><button type="button">second</button>
    </PlatformPage>;
  }
  window.history.replaceState(null, '', '/mars/arrival?v=1&tab=first');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Page /></PlatformProvider></I18nProvider>);
  screen.getByRole('button', { name: 'first' }).focus();
  act(() => navigate('/mars/arrival?v=1&tab=second', { focus: 'page' }));
  expect(screen.getByRole('button', { name: 'second' })).toHaveFocus();
});

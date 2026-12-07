import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { House } from 'lucide-react';
import { groupId } from '@ap/contracts';
import { useScreenIdentity } from '../../host';
import { createRegistry, I18nProvider, PlatformProvider } from '../../index';
import { noContext, testAdapter, testMenu, testSession, testSpace } from '../../testing';

const space = testSpace();
const registry = createRegistry({
  spaces: [space],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: space.id }],
  menus: [testMenu({ context: noContext })],
});

afterEach(cleanup);

function Identity({ label }: { label: string }) {
  return <output aria-label={label}>{useScreenIdentity()}</output>;
}

it('shares the current screen key with callers that mount after a session snapshot changes', () => {
  let session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session });
  const page = ({ showLate = false, heading = 'Home' } = {}) => <I18nProvider>
    <PlatformProvider adapter={adapter} registry={registry}>
      <h1>{heading}</h1>
      <Identity label="Early caller" />
      {showLate && <Identity label="Late caller" />}
    </PlatformProvider>
  </I18nProvider>;
  const { rerender } = render(page());
  const early = screen.getByLabelText('Early caller');
  const initial = early.textContent;

  // Supply a new snapshot for the same user without a revision notification.
  session = testSession(['platform:view'], { user: { name: 'Updated name' } });
  rerender(page());
  const current = early.textContent;
  expect(current).not.toBe(initial);

  rerender(page({ showLate: true }));
  const late = screen.getByLabelText('Late caller');
  expect(late.textContent).toBe(current);

  rerender(page({ showLate: true, heading: 'Updated heading' }));
  expect(early.textContent).toBe(current);
  expect(late.textContent).toBe(current);
});

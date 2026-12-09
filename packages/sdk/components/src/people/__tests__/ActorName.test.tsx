import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, type GroupMember } from '@ap/contracts';
import { createRegistry, I18nProvider, PeopleNamesScope, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { ActorName } from '../ActorName';

const KNOWN = 'a1b2c3d4-0000-4000-8000-000000000001';
const UNNAMED = 'abcdef12-3456-4000-8000-000000000002';
const ME = 'me';
const space = testSpace();
const menu = testMenu();
const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
const person = (userId: string, displayName: string): GroupMember => ({ userId, displayName, affiliation: '' });

function mount(children: ReactNode) {
  const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.flatMap(id => id === KNOWN ? [person(id, '김개발')] : []));
  const session = testSession([], { user: { id: ME } });
  const adapter = testAdapter({ lookupPeople, session: () => session });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider></I18nProvider>);
  return lookupPeople;
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

afterEach(cleanup);

it('reads the looked-up name, «나» for the viewer and a short id for anyone else, in one scoped lookup', async () => {
  const lookupPeople = mount(<PeopleNamesScope>
    <ActorName id={KNOWN} /> <ActorName id={ME} /> <ActorName id={UNNAMED} />
  </PeopleNamesScope>);
  await flush();
  expect(screen.getByText('김개발')).toBeInTheDocument();
  expect(screen.getByText('나')).toBeInTheDocument();
  expect(screen.getByText('사용자 abcdef12')).toBeInTheDocument();
  expect(lookupPeople).toHaveBeenCalledTimes(1);
});

it.each([null, undefined, ''])('reads «—» without a person (%s)', id => {
  const lookupPeople = mount(<ActorName id={id} />);
  expect(screen.getByText('—')).toBeInTheDocument();
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(lookupPeople).not.toHaveBeenCalled();
});

it('exposes the full id to keyboard and assistive technology, not only as a title', async () => {
  mount(<ActorName id={KNOWN} />);
  await flush();
  const name = screen.getByText('김개발');
  expect(name).toHaveAttribute('tabindex', '0');
  expect(name).toHaveAccessibleDescription(KNOWN);
  // Explicitly, not only through the title fallback that screen readers announce unevenly.
  expect(name).toHaveAttribute('aria-description', KNOWN);
  // The id is a description only: it is never text of the page.
  expect(document.body).not.toHaveTextContent(KNOWN);
  // Pointer hover keeps the native title (the look before this piece).
  expect(name).toHaveAttribute('title', KNOWN);
  // Keyboard focus opens the id as a tooltip; jsdom answers `:focus-visible` for a programmatic focus.
  act(() => { name.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent(KNOWN);
});

it('draws its keyboard focus outline clear of the glyphs, like other inline focusables', async () => {
  mount(<ActorName id={KNOWN} />);
  await flush();
  // The shared inline pattern: an outline (follows wrapped inline boxes, needs no offset colour) 2px outside the text.
  expect(screen.getByText('김개발')).toHaveClass('focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-focus-ring');
});

it('inside a control: no tab stop of its own, and the id stays out of the control\'s name', async () => {
  mount(<button type="button" aria-description={KNOWN}>r2 <ActorName id={KNOWN} tabStop={false} /></button>);
  await flush();
  expect(screen.getByRole('button', { name: 'r2 김개발' })).toHaveAccessibleDescription(KNOWN);
  expect(screen.getByText('김개발')).not.toHaveAttribute('tabindex');
  expect(screen.getByText('김개발')).toHaveAttribute('title', KNOWN);
  expect(screen.queryByRole('tooltip')).toBeNull();
});

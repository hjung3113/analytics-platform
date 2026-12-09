import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, type GroupMember } from '@ap/contracts';
import { createRegistry, I18nProvider, PeopleNamesScope, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { ActorName, useActorNameList } from '../ActorName';

const KNOWN = 'a1b2c3d4-0000-4000-8000-000000000001';
/** What a tooltip shows of an id: the first eight characters and «…» (`shortId`). */
const KNOWN_SHORT = 'a1b2c3d4…';
const UNNAMED = 'abcdef12-3456-4000-8000-000000000002';
/** A second person with the same display name as KNOWN. */
const NAMESAKE = 'a1b2c3d4-0000-4000-8000-000000000009';
const ME = 'me';
const space = testSpace();
const menu = testMenu();
const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
const person = (userId: string, displayName: string): GroupMember => ({ userId, displayName, affiliation: '' });

function mount(children: ReactNode) {
  const lookupPeople = vi.fn(async (ids: readonly string[]) => ids.flatMap(id => id === KNOWN || id === NAMESAKE ? [person(id, '김개발')] : []));
  const session = testSession([], { user: { id: ME } });
  const adapter = testAdapter({ lookupPeople, session: () => session });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider></I18nProvider>);
  return lookupPeople;
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
/** Text a person can see: text under a `hidden` element is out of the page. */
function visibleText(root: Element): string {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement?.closest('[hidden]')) text += node.textContent;
  return text;
}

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

it('shows a name the read already carries and asks nothing for it; an empty one falls back to the Kernel rule', async () => {
  const lookupPeople = mount(<PeopleNamesScope><ActorName id={UNNAMED} name="서버 이름" /> <ActorName id={KNOWN} name="" /></PeopleNamesScope>);
  await flush();
  expect(screen.getByText('서버 이름')).toHaveAttribute('title', UNNAMED);
  expect(screen.getByText('김개발')).toBeInTheDocument();
  expect(lookupPeople.mock.calls.flatMap(([ids]) => ids)).toEqual([KNOWN]);
});

it.each([null, undefined, ''])('reads «—» without a person (%s)', id => {
  const lookupPeople = mount(<ActorName id={id} />);
  expect(screen.getByText('—')).toBeInTheDocument();
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(lookupPeople).not.toHaveBeenCalled();
});

it('describes the name by a hidden element holding the full id, once, closed and open (C7)', async () => {
  mount(<ActorName id={KNOWN} />);
  await flush();
  const name = screen.getByText('김개발');
  expect(name).toHaveAttribute('tabindex', '0');
  const described = document.getElementById(name.getAttribute('aria-describedby') ?? '');
  expect(described).toHaveAttribute('hidden');
  expect(described).toHaveTextContent(new RegExp(`^${KNOWN}$`));
  expect(name).toHaveAccessibleDescription(KNOWN);
  expect(name).not.toHaveAttribute('aria-description');
  // Closed, the id is never visible text of the page.
  expect(visibleText(document.body)).not.toContain(KNOWN);
  // Pointer hover keeps the native title (the look before this piece).
  expect(name).toHaveAttribute('title', KNOWN);
  // Keyboard focus opens the short id (first eight characters and «…») as a tooltip, never the full id as visible text;
  // the description (and the native title on hover) stays the full id.
  act(() => { name.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent(KNOWN_SHORT);
  expect(screen.getByRole('tooltip')).not.toHaveTextContent(KNOWN);
  expect(visibleText(document.body)).not.toContain(KNOWN);
  expect(name).toHaveAccessibleDescription(KNOWN);
  expect(name).toHaveAttribute('title', KNOWN);
});

it('draws its keyboard focus outline clear of the glyphs, like other inline focusables', async () => {
  mount(<ActorName id={KNOWN} />);
  await flush();
  expect(screen.getByText('김개발')).toHaveClass('focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-focus-ring');
});

it('in a list, each person\'s first name is the tab stop with the tooltip; a repeat is not focusable and is described by that same id element', async () => {
  const user = userEvent.setup();
  const ids = [KNOWN, UNNAMED, KNOWN, null, KNOWN];
  function Rows() {
    const names = useActorNameList(ids);
    return <ul>{ids.map((id, index) => <li key={index}><ActorName id={id} {...names(index)} /></li>)}</ul>;
  }
  mount(<PeopleNamesScope><Rows /><button type="button">다음 동작</button></PeopleNamesScope>);
  await flush();
  const [first, ...repeats] = screen.getAllByText('김개발');
  expect(repeats).toHaveLength(2);
  expect(first).toHaveAttribute('tabindex', '0');
  const description = document.getElementById(first!.getAttribute('aria-describedby') ?? '');
  expect([description?.hidden, description?.textContent]).toEqual([true, KNOWN]);
  for (const repeat of repeats) {
    expect(repeat).not.toHaveAttribute('tabindex');
    expect(repeat).toHaveAttribute('title', KNOWN);
    expect(repeat.getAttribute('aria-describedby')).toBe(first!.getAttribute('aria-describedby'));
  }
  // One id element per person: the repeats render none of their own.
  expect(document.querySelectorAll('[hidden]')).toHaveLength(2);
  // Tab visits one name per person, then moves on; the first name opens the tooltip.
  await user.tab();
  expect(first).toHaveFocus();
  expect(screen.getByRole('tooltip')).toHaveTextContent(KNOWN_SHORT);
  expect(screen.getByRole('tooltip')).not.toHaveTextContent(KNOWN);
  await user.tab();
  expect(screen.getByText('사용자 abcdef12')).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: '다음 동작' })).toHaveFocus();
});

it('inside a control: no tab stop; it holds the id element the control is described by, and the id stays on pointer hover', async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  mount(<button type="button" aria-describedby="publisher" onClick={select}>r2 <ActorName id={KNOWN} mode="inControl" descriptionId="publisher" /></button>);
  await flush();
  const button = screen.getByRole('button', { name: 'r2 김개발' });
  expect(button).toHaveAccessibleDescription(KNOWN);
  const name = screen.getByText('김개발');
  expect(name).not.toHaveAttribute('tabindex');
  expect(name).toHaveAttribute('title', KNOWN);
  await user.tab();
  expect(button).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(select).toHaveBeenCalledTimes(1);
  expect(visibleText(document.body)).not.toContain(KNOWN);
});

import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, type GroupMember } from '@ap/contracts';
import { createRegistry, I18nProvider, PeopleNamesScope, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { ActorIdsButton, ActorIdTip, ActorName } from '../ActorName';

const KNOWN = 'a1b2c3d4-0000-4000-8000-000000000001';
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
  // Keyboard focus opens the id as a tooltip; the description stays the one id.
  act(() => { name.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent(KNOWN);
  expect(name).toHaveAccessibleDescription(KNOWN);
});

it('draws its keyboard focus outline clear of the glyphs, like other inline focusables', async () => {
  mount(<ActorName id={KNOWN} />);
  await flush();
  expect(screen.getByText('김개발')).toHaveClass('focus-visible:outline-2', 'focus-visible:outline-offset-2', 'focus-visible:outline-focus-ring');
});

it('without a tab stop: plain text with the id on pointer hover only', async () => {
  mount(<p><ActorName id={KNOWN} tabStop={false} /></p>);
  await flush();
  const name = screen.getByText('김개발');
  expect(name).not.toHaveAttribute('tabindex');
  expect(name).toHaveAttribute('title', KNOWN);
  expect(name).not.toHaveAttribute('aria-describedby');
});

it('ActorIdTip: an existing control shows and describes the id on keyboard focus, one tab stop, its own action kept (C4)', async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  mount(<ul><li><ActorIdTip id={KNOWN}><button type="button" onClick={select}>r2 <ActorName id={KNOWN} tabStop={false} /></button></ActorIdTip></li></ul>);
  await flush();
  const button = screen.getByRole('button', { name: 'r2 김개발' });
  // The name inside keeps the pointer title; the row's button gets none of its own.
  expect(button).not.toHaveAttribute('title');
  await user.tab();
  expect(button).toHaveFocus();
  expect(screen.getByRole('tooltip')).toHaveTextContent(KNOWN);
  expect(button).toHaveAccessibleDescription(KNOWN);
  await user.keyboard('{Enter}');
  expect(select).toHaveBeenCalledTimes(1);
  await user.tab();
  expect(button).not.toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(visibleText(document.body)).not.toContain(KNOWN);
});

it('ActorIdsButton: one tab stop for a list of repeated names; it lists each person once by id, namesakes apart (C6)', async () => {
  const user = userEvent.setup();
  const ids = [KNOWN, KNOWN, KNOWN, NAMESAKE, null, UNNAMED, KNOWN];
  mount(<PeopleNamesScope><section aria-label="변경점">
    <ul>{ids.map((id, index) => <li key={index}><ActorName id={id} tabStop={false} /></li>)}</ul>
    <ActorIdsButton ids={ids} />
    <button type="button">다음 동작</button>
  </section></PeopleNamesScope>);
  await flush();
  const show = screen.getByRole('button', { name: '사람 ID 보기' });
  await user.tab();
  expect(show).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: '다음 동작' })).toHaveFocus();

  await user.click(show);
  const list = within(await screen.findByRole('list', { name: '사람 ID' }));
  const rows = list.getAllByRole('listitem').map(row => row.textContent);
  expect(rows).toEqual([`김개발${KNOWN}`, `김개발${NAMESAKE}`, `사용자 abcdef12${UNNAMED}`]);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('list', { name: '사람 ID' })).toBeNull();
  expect(show).toHaveFocus();
});

it('ActorIdsButton draws nothing without a person', () => {
  mount(<ActorIdsButton ids={[null, undefined, '']} />);
  expect(screen.queryByRole('button')).toBeNull();
});

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupId, type GroupMember } from '@ap/contracts';
import { createRegistry, I18nProvider, PeopleNamesScope, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { ActorName } from '../ActorName';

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

function mount(children: ReactNode, lookup = async (ids: readonly string[]) => ids.flatMap(id => id === KNOWN || id === NAMESAKE ? [person(id, '김개발')] : [])) {
  const lookupPeople = vi.fn(lookup);
  const session = testSession([], { user: { id: ME } });
  const adapter = testAdapter({ lookupPeople, session: () => session });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>{children}</PlatformProvider></I18nProvider>);
  return lookupPeople;
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

afterEach(cleanup);

it('reads the looked-up name, «나» for the viewer and «이름 확인 불가» for anyone else, in one scoped lookup', async () => {
  const lookupPeople = mount(<PeopleNamesScope>
    <ActorName id={KNOWN} /> <ActorName id={ME} /> <ActorName id={UNNAMED} />
  </PeopleNamesScope>);
  await flush();
  expect(screen.getByText('김개발')).toBeInTheDocument();
  expect(screen.getByText('나')).toBeInTheDocument();
  expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
  expect(lookupPeople).toHaveBeenCalledTimes(1);
});

it('shows a name the read already carries and asks nothing for it; an empty one falls back to the Kernel rule', async () => {
  const lookupPeople = mount(<PeopleNamesScope><ActorName id={UNNAMED} name="서버 이름" /> <ActorName id={KNOWN} name="" /></PeopleNamesScope>);
  await flush();
  expect(screen.getByText('서버 이름')).not.toHaveAttribute('title');
  expect(screen.getByText('김개발')).toBeInTheDocument();
  expect(lookupPeople.mock.calls.flatMap(([ids]) => ids)).toEqual([KNOWN]);
});

it('uses «이름 확인 불가» when the lookup has no name and never exposes the id or a prefix', async () => {
  mount(<><ActorName id="opaque" /><ActorName id={UNNAMED} /></>);
  await flush();
  expect(screen.getAllByText('이름 확인 불가')).toHaveLength(2);
  expect(document.body.textContent).not.toContain('opaque');
  expect(document.body.textContent).not.toContain(UNNAMED);
  expect(document.body.textContent).not.toContain('abcdef12');
});

it('shows «…» while a lookup is pending and settles to the resolved name or «이름 확인 불가»', async () => {
  let resolveLookup!: (members: GroupMember[]) => void;
  const pending = new Promise<GroupMember[]>(resolve => { resolveLookup = resolve; });
  mount(<PeopleNamesScope><ActorName id={KNOWN} /><ActorName id={UNNAMED} /></PeopleNamesScope>, () => pending);

  expect(screen.getAllByText('…')).toHaveLength(2);
  expect(screen.queryByText('이름 확인 불가')).toBeNull();

  resolveLookup([person(KNOWN, '김개발')]);
  await flush();
  expect(screen.getByText('김개발')).toBeInTheDocument();
  expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
});

it.each([
  ['exact', KNOWN, KNOWN, '이름 확인 불가'],
  ['padded', KNOWN, ` ${KNOWN} `, '이름 확인 불가'],
  ['uppercase UUID', KNOWN, KNOWN.toUpperCase(), '이름 확인 불가'],
  ['padded display', KNOWN, ' 김개발 ', '김개발'],
  ['case-sensitive opaque id', 'opaque', 'OPAQUE', 'OPAQUE'],
  ['opaque id padded on both sides', 'opa-42 ', 'opa-42 ', '이름 확인 불가'],
  ['different bare UUID', 'opa-42 ', UNNAMED, '이름 확인 불가'],
])('normalises %s text from both the read and the directory', async (_case, id, name, expected) => {
  const mountLookup = mount(<>
    <button type="button">읽기 <ActorName id={id} name={name} /></button>
    <button type="button">조회 <ActorName id={id} /></button>
  </>, async () => [person(id, name)]);
  await flush();
  expect(mountLookup).toHaveBeenCalledWith([id], expect.any(AbortSignal));
  for (const source of ['읽기', '조회']) {
    const button = screen.getByRole('button', { name: `${source} ${expected}` });
    expect(button.querySelector('span')?.textContent).toBe(expected);
  }
});

it.each([null, undefined, ''])('reads «—» without a person (%s)', id => {
  const lookupPeople = mount(<ActorName id={id} />);
  expect(screen.getByText('—')).toBeInTheDocument();
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(lookupPeople).not.toHaveBeenCalled();
});

it('renders plain text without an id in the DOM, title, description or tooltip', async () => {
  const user = userEvent.setup();
  mount(<><ActorName id={KNOWN} /><button type="button">다음 동작</button></>);
  await flush();
  const name = screen.getByText('김개발');
  expect(name).not.toHaveAttribute('tabindex');
  expect(name).not.toHaveAttribute('title');
  expect(name).not.toHaveAttribute('aria-describedby');
  expect(name).not.toHaveAttribute('aria-description');
  expect(name).not.toHaveAccessibleDescription();
  expect(document.body.textContent).not.toContain(KNOWN);
  await user.hover(name);
  await user.tab();
  expect(screen.getByRole('button', { name: '다음 동작' })).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(document.body.textContent).not.toContain(KNOWN_SHORT);
});

it('keeps repeated names as text and Tab moves directly to the next control', async () => {
  const user = userEvent.setup();
  const ids = [KNOWN, UNNAMED, KNOWN, null, KNOWN];
  mount(<PeopleNamesScope><ul>{ids.map((id, index) => <li key={index}><ActorName id={id} /></li>)}</ul><button type="button">다음 동작</button></PeopleNamesScope>);
  await flush();
  const [first, ...repeats] = screen.getAllByText('김개발');
  expect(repeats).toHaveLength(2);
  for (const name of [first, ...repeats]) {
    expect(name).not.toHaveAttribute('tabindex');
    expect(name).not.toHaveAttribute('title');
    expect(name).not.toHaveAccessibleDescription();
  }
  expect(screen.getByText('이름 확인 불가')).toBeVisible();
  await user.tab();
  expect(screen.getByRole('button', { name: '다음 동작' })).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('inside a control: the name reads as part of the control and does not describe it with an id', async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  mount(<button type="button" onClick={select}>r2 <ActorName id={KNOWN} /></button>);
  await flush();
  const button = screen.getByRole('button', { name: 'r2 김개발' });
  expect(button).not.toHaveAccessibleDescription();
  const name = screen.getByText('김개발');
  expect(name).not.toHaveAttribute('tabindex');
  expect(name).not.toHaveAttribute('title');
  await user.tab();
  expect(button).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(select).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toContain(KNOWN);
});

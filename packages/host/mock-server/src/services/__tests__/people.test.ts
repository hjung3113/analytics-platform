import { describe, expect, it } from 'vitest';
import { createMockAdapter } from '../../adapter';
import { getRole, setRole } from '../../server';
import type { RoleId } from '../../world';
import { MockRegistrationError } from '../../query/endpoints';
import { createLocalSavedViewStore } from '../../saved-view/saved-view-store';
import { defaultSavedViewSeed } from '../../saved-view/saved-view-seed';
import { MOCK_PEOPLE, type DirectoryPerson } from '../people';

const signal = new AbortController().signal;
/** Every person a search by each listed name finds, read back through the adapter's exact lookup. */
async function parity(people: readonly DirectoryPerson[], adapterPeople?: readonly DirectoryPerson[]) {
  const adapter = createMockAdapter({ endpoints: [], registry: { menus: [] }, latency: 0, ...(adapterPeople ? { people: adapterPeople } : {}) });
  const store = createLocalSavedViewStore({ seed: { ...defaultSavedViewSeed, directory: people } });
  const found = (await Promise.all(people.map(person => store.searchPeople(person.displayName, signal)))).flat();
  const ids = [...new Set(found.map(person => person.userId))];
  const looked = await adapter.lookupPeople(ids);
  return { found, looked };
}

describe('one mock people list (3763i Q38)', () => {
  it('every searchPeople result reads back through lookupPeople with the same name and affiliation', async () => {
    const { found, looked } = await parity(MOCK_PEOPLE);
    expect(found.length).toBeGreaterThanOrEqual(MOCK_PEOPLE.length);
    for (const person of found) expect(looked.find(row => row.userId === person.userId)).toEqual(person);
  });

  it('an assembly that adds people gives the same list to both ports, and the parity holds for the added person', async () => {
    const people = [...MOCK_PEOPLE, { userId: 'synthetic-developer', displayName: '합성 개발자', affiliation: '합성팀' }];
    const { found, looked } = await parity(people, people);
    expect(looked).toContainEqual({ userId: 'synthetic-developer', displayName: '합성 개발자', affiliation: '합성팀' });
    for (const person of found) expect(looked.find(row => row.userId === person.userId)).toEqual(person);
  });

  it('names each session user as lookup and search do, and keeps the role label as the title', async () => {
    const adapter = createMockAdapter({ endpoints: [], registry: { menus: [] }, latency: 0 });
    const previous = getRole();
    try {
      for (const [role, title] of [['engineer', '공정 엔지니어'], ['admin', '플랫폼 관리자'], ['viewer', '현업 문의자']] as const satisfies readonly [RoleId, string][]) {
        setRole(role);
        const { user } = adapter.session();
        const [looked] = await adapter.lookupPeople([role]);
        expect(user.name).toBe(looked?.displayName);
        expect(user.title.ko).toBe(title);
      }
    } finally { setRole(previous); }
  });

  it.each([
    ['a duplicate id', [...MOCK_PEOPLE, { userId: 'engineer', displayName: '다른 이름', affiliation: '' }]],
    ['an empty name', [{ userId: 'nameless', displayName: '', affiliation: '' }]],
  ] as const)('rejects %s at registration', (_, people) => {
    expect(() => createMockAdapter({ endpoints: [], registry: { menus: [] }, people })).toThrow(MockRegistrationError);
  });
});

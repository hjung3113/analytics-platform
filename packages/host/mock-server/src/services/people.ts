// Data only, no runtime import: the world (session users) reads it too, so it must not pull the engine in.
import type { GroupMember } from '@ap/contracts';

/** One person of the mock directory: the `GroupMember` both people ports answer with. */
export type DirectoryPerson = GroupMember;

/**
 * The one mock people list. `lookupPeople` (adapter) and `searchPeople` (local saved-view store) both answer from it, so a
 * person picked through search reads back with the same name. The mock roles are people too: their session `name` comes
 * from here (`world.ts`), and their role label is the session `title`. Fictional people; two share a name so the
 * affiliation line has work to do.
 */
export const MOCK_PEOPLE: readonly DirectoryPerson[] = [
  { userId: 'engineer', displayName: '한지우', affiliation: '포토공정1팀' },
  { userId: 'admin', displayName: '오세진', affiliation: '플랫폼운영팀' },
  { userId: 'viewer', displayName: '문하늘', affiliation: '현업지원팀' },
  { userId: 'u-kangminseo', displayName: '강민서', affiliation: '포토공정1팀' },
  { userId: 'u-yoondohyun', displayName: '윤도현', affiliation: '식각공정팀' },
  { userId: 'u-seojia', displayName: '서지아', affiliation: '공정기술팀' },
  { userId: 'u-limchaewon', displayName: '임채원', affiliation: '공정기술팀' },
  { userId: 'u-kimminjun-a', displayName: '김민준', affiliation: '포토공정1팀' },
  { userId: 'u-kimminjun-b', displayName: '김민준', affiliation: '설비기술팀' },
];

const member = ({ userId, displayName, affiliation }: DirectoryPerson): GroupMember => ({ userId, displayName, affiliation });

/** Exact ids, in the asked order; an unknown id is absent, never a placeholder. */
export const findPeople = (directory: readonly DirectoryPerson[], ids: readonly string[]): GroupMember[] =>
  ids.flatMap(id => { const person = directory.find(candidate => candidate.userId === id); return person ? [member(person)] : []; });

/** Free text over name and affiliation, case ignored; a blank query finds nobody. */
export function searchDirectory(directory: readonly DirectoryPerson[], query: string): GroupMember[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return directory.filter(p => p.displayName.toLowerCase().includes(q) || p.affiliation.toLowerCase().includes(q)).map(member);
}

/** The display name of a listed person, or the id itself when the list does not know it (never a blank). */
export const personName = (directory: readonly DirectoryPerson[], id: string): string =>
  directory.find(person => person.userId === id)?.displayName ?? id;

/** An actor as the server joins it for a menu row: the id with `personName`'s name. Menu mocks stamp this, never the role id as the name. */
export const personRef = (directory: readonly DirectoryPerson[], id: string): { id: string; displayName: string } =>
  ({ id, displayName: personName(directory, id) });

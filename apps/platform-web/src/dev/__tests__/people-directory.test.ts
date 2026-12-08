import { expect, it } from 'vitest';
import { fixtureId } from '@ap/menu-log-models/mock';
import { registry } from '../../menus';
import { createAssembly, MOCK_DIRECTORY } from '../mock-assembly';

const signal = new AbortController().signal;

it('answers people search and exact lookup from one list: every search result reads back with the same name (3763i Q38, MNU-01 parity)', async () => {
  const assembly = await createAssembly({ registry });
  if (!('adapter' in assembly) || !assembly.savedViews) throw new Error('Missing mock adapter or saved-view store');
  const found = (await Promise.all(MOCK_DIRECTORY.map(person => assembly.savedViews!.searchPeople(person.displayName, signal)))).flat();
  expect(new Set(found.map(person => person.userId))).toEqual(new Set(MOCK_DIRECTORY.map(person => person.userId)));
  const looked = await assembly.adapter.lookupPeople([...new Set(found.map(person => person.userId))]);
  for (const person of found) expect(looked.find(row => row.userId === person.userId)).toEqual(person);
});

it('names the log lifecycle fixture actor and the mock roles, as the project history names them', async () => {
  const assembly = await createAssembly({ registry });
  if (!('adapter' in assembly)) throw new Error('Missing mock adapter');
  const looked = await assembly.adapter.lookupPeople([fixtureId(41), 'engineer', 'admin', 'viewer']);
  expect(looked.map(person => person.userId)).toEqual([fixtureId(41), 'engineer', 'admin', 'viewer']);
  expect(looked[0]?.displayName).toBe('김개발');
});

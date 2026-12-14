import type { GroupMember } from '@ap/contracts';
import { expect, it } from 'vitest';
import { prepareMemberLabels } from '../people';

const SEED = 0x4085a419;
const TRIALS = 2500;
const UNAVAILABLE = 'Name unavailable';
const ISOLATED = { userId: 'isolated', displayName: 'Isolated Person', affiliation: 'Independent Team' };

function createRandom(seed: number) {
  let state = seed;
  return (length: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % length;
  };
}

function visibleChoices(selected: GroupMember[], results: GroupMember[]) {
  const { displayResults, knownLabels } = prepareMemberLabels(selected, results, UNAVAILABLE);
  return {
    rows: displayResults.map(({ member, labelChanged, label, displayName, affiliation }) => ({
      id: member.userId,
      text: labelChanged ? label : `${displayName} ${affiliation}`.trim(),
      name: label,
      labelChanged,
    })),
    chips: selected.map(({ userId }, index) => ({ id: userId, text: knownLabels[index]! })),
  };
}

function words(text: string) {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

it(`keeps displayed choices distinct and stable (seed 0x${SEED.toString(16)})`, () => {
  const random = createRandom(SEED);
  const collisions: string[] = [];
  const firstChangedByOrder: string[] = [];
  const firstInconsistent: string[] = [];

  for (let trial = 0; trial < TRIALS; trial += 1) {
    const accounts = Array.from({ length: 2 + random(5) }, (_, index) => ({
      accountId: random(2) ? `account-${index}` : '',
      loginId: random(2) ? `login-${index}` : '',
      localId: `member-${index}`,
    }));
    const ids = accounts.map(({ accountId, localId }) => accountId || localId);
    const vocabulary = ['Alex', 'Café', 'Studio', UNAVAILABLE, ...accounts.map(({ loginId }) => loginId), ...ids];
    const phrase = (text: string) => {
      const variants = [text, text.normalize('NFD'), `  ${text.replaceAll(' ', '  ')}  `];
      return variants[random(variants.length)]!;
    };
    const name = vocabulary[random(vocabulary.length)]!;
    const affiliation = vocabulary[random(vocabulary.length)]!;
    const shared = [name, `${name} ${affiliation}`, `${name} (${affiliation})`];
    const names = ['', ...vocabulary, ...shared, ...ids.map(id => `${name} · ${id}`), ...ids.map(id => `${shared[2]} · ${id}`)];
    const affiliations = ['', '', affiliation, ...vocabulary, ...ids.map(id => `· ${id}`)];
    const snapshot = (userId: string): GroupMember => ({
      userId,
      displayName: phrase(names[random(names.length)]!),
      affiliation: phrase(affiliations[random(affiliations.length)]!),
    });
    const results = ids.filter(() => random(4) !== 0).map(snapshot);
    const selected = ids.filter(() => random(3) !== 0).map(id => {
      const result = results.find(member => member.userId === id);
      return result && random(2) ? result : snapshot(id);
    });
    results.push(ISOLATED);
    selected.push(ISOLATED);

    const { rows, chips } = visibleChoices(selected, results);
    const seen = new Map<string, string>();
    for (const { id, text } of [...rows, ...chips]) {
      const key = words(text);
      const previous = seen.get(key);
      if (previous !== undefined && previous !== id && collisions.length === 0) {
        collisions.push(`trial ${trial}: ${previous} and ${id} display ${JSON.stringify(key)}`);
      }
      seen.set(key, id);
    }

    for (const row of rows.filter(row => row.labelChanged)) {
      const chip = chips.find(chip => chip.id === row.id);
      if ((row.name !== row.text || (chip && chip.text !== row.text)) && firstInconsistent.length === 0) {
        firstInconsistent.push(`trial ${trial}: ${row.id}`);
      }
    }
    expect(rows.at(-1)).toEqual({
      id: ISOLATED.userId, text: 'Isolated Person Independent Team',
      name: 'Isolated Person (Independent Team)', labelChanged: false,
    });
    expect(chips.at(-1)?.text).toBe('Isolated Person (Independent Team)');

    const reversed = visibleChoices([...selected].reverse(), [...results].reverse());
    if ((JSON.stringify(rows) !== JSON.stringify(reversed.rows.reverse()) ||
      JSON.stringify(chips) !== JSON.stringify(reversed.chips.reverse())) && firstChangedByOrder.length === 0) {
      firstChangedByOrder.push(`trial ${trial}`);
    }
  }

  expect(collisions).toEqual([]);
  expect(firstInconsistent).toEqual([]);
  expect(firstChangedByOrder).toEqual([]);
});

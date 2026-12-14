import { disambiguateLabels, personFallbackLabel, type GroupMember } from '@ap/contracts';

/** Adds or removes one person by id; the list keeps its order and never holds a person twice. */
export function toggleMember(list: readonly GroupMember[], member: GroupMember): GroupMember[] {
  return list.some(item => item.userId === member.userId) ? list.filter(item => item.userId !== member.userId) : [...list, member];
}

export type PersonNotation = {
  member: GroupMember;
  text: string;
  parts: readonly [primary: string, muted?: string];
};

export function personNotations(
  selected: readonly GroupMember[],
  results: readonly GroupMember[],
  unavailableName: string,
): { selected: PersonNotation[]; results: PersonNotation[] } {
  const entries = [...selected, ...results].map((member, index) => {
    const name = personFallbackLabel({ id: member.userId, displayName: member.displayName, unavailableText: unavailableName });
    const affiliation = personFallbackLabel({ id: member.userId, displayName: member.affiliation, unavailableText: '' });
    const text = affiliation ? `${name} ${affiliation}` : name;
    return { member, text, mutedFrom: name.length, isResult: index >= selected.length };
  });

  // A current search result supplies the shared notation for a stale selected snapshot.
  const preferredById = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    const id = entry.member.userId;
    const current = preferredById.get(id);
    if (!current) {
      preferredById.set(id, entry);
      continue;
    }
    const earlier = entry.text < current.text || (entry.text === current.text && entry.mutedFrom < current.mutedFrom);
    if (entry.isResult === current.isResult ? earlier : entry.isResult) preferredById.set(id, entry);
  }

  const choices = entries.map(entry => ({ member: entry.member, preferred: preferredById.get(entry.member.userId) ?? entry }));
  const labels = disambiguateLabels(choices.map(({ member, preferred }) => ({ id: member.userId, text: preferred.text })));
  const notations = choices.map(({ member, preferred: { text: base, mutedFrom } }, index): PersonNotation => {
    const text = labels[index];
    if (text === undefined) throw new Error('Expected a label for each person choice');
    const parts: PersonNotation['parts'] = text === base
      ? [text.slice(0, mutedFrom), text.slice(mutedFrom)]
      : [text];
    return { member, text, parts };
  });

  return { selected: notations.slice(0, selected.length), results: notations.slice(selected.length) };
}

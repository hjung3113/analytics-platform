import { useMemo, useState } from 'react';
import { disambiguateLabels, personFallbackLabel, personLabelAlternate, preferDistinctLabels, type GroupMember } from '@ap/contracts';

/** Adds or removes one person by id; the list keeps its order and never holds a person twice. */
export function toggleMember(list: readonly GroupMember[], member: GroupMember): GroupMember[] {
  return list.some(item => item.userId === member.userId) ? list.filter(item => item.userId !== member.userId) : [...list, member];
}

export type PersonNotation = {
  member: GroupMember;
  text: string;
  parts: readonly [name: string, remainder: string];
  suffixed: boolean;
};

export function personNotations(
  selected: readonly GroupMember[],
  results: readonly GroupMember[],
  unavailableName: string,
  confirmed?: ReadonlyMap<string, PersonNotation>,
): { selected: PersonNotation[]; results: PersonNotation[] } {
  const entries = [...selected, ...results].map((member, index) => {
    const name = personFallbackLabel({ id: member.userId, displayName: member.displayName, unavailableText: unavailableName });
    const affiliation = personFallbackLabel({ id: member.userId, displayName: member.affiliation, unavailableText: '' });
    const text = affiliation ? `${name} ${affiliation}` : name;
    return { member, text, nameEnd: name.length, isResult: index >= selected.length };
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
    const earlier = entry.text < current.text || (entry.text === current.text && entry.nameEnd < current.nameEnd);
    if (entry.isResult === current.isResult ? earlier : entry.isResult) preferredById.set(id, entry);
  }

  const choices = entries.map(entry => ({ member: entry.member, preferred: preferredById.get(entry.member.userId) ?? entry }));
  const alternatives = choices.map(({ preferred: { member, text, nameEnd } }) =>
    personLabelAlternate(text.slice(0, nameEnd), text.slice(nameEnd), member.disambiguation),
  );
  const preferredLabels = preferDistinctLabels(choices.map(({ member, preferred }, index) => ({
    id: member.userId, text: preferred.text, alternate: alternatives[index]?.text,
  })));
  const labels = disambiguateLabels(choices.map(({ member, preferred }, index) => ({ id: member.userId, text: preferredLabels[index] ?? preferred.text })));
  const notations = choices.map(({ member, preferred: { text: base, nameEnd } }, index): PersonNotation => {
    const text = labels[index] ?? base;
    const held = index < selected.length ? confirmed?.get(member.userId) : undefined;
    if (held && text === base) return held;
    const alternate = alternatives[index];
    const split = alternate && preferredLabels[index] === alternate.text ? alternate.name.length : nameEnd;
    return { member, text, parts: [text.slice(0, split), text.slice(split)], suffixed: text !== base };
  });

  return { selected: notations.slice(0, selected.length), results: notations.slice(selected.length) };
}

/** A checked choice keeps its confirmed notation when the search narrows or clears. */
export function usePersonNotations(selected: readonly GroupMember[], results: readonly GroupMember[], unavailableName: string) {
  const [confirmed, setConfirmed] = useState<ReadonlyMap<string, PersonNotation>>(() => new Map());
  const notations = useMemo(() => personNotations(selected, results, unavailableName, confirmed),
    [selected, results, unavailableName, confirmed]);
  const remember = (notation: PersonNotation, { checked }: { checked: boolean }) => {
    setConfirmed(current => {
      const next = new Map(current);
      if (checked && notation.suffixed) next.set(notation.member.userId, notation);
      else next.delete(notation.member.userId);
      return next;
    });
  };
  return { ...notations, remember };
}

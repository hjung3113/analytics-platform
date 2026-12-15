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

const memberName = (member: GroupMember) => member.personDisplayName ?? member.displayName;

function samePresentation(a: GroupMember, b: GroupMember) {
  return memberName(a) === memberName(b) && a.affiliation === b.affiliation && a.disambiguation === b.disambiguation;
}

export function personNotations(
  selected: readonly GroupMember[],
  results: readonly GroupMember[],
  unavailableName: string,
  confirmed?: ReadonlyMap<string, PersonNotation>,
): { selected: PersonNotation[]; results: PersonNotation[] } {
  const entries = [...selected, ...results].map((snapshot, index) => {
    const held = confirmed?.get(snapshot.userId);
    const member = index < selected.length ? held?.member ?? snapshot : snapshot;
    const name = personFallbackLabel({ id: member.userId, displayName: memberName(member), unavailableText: unavailableName });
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

  const choices = entries.map(entry => {
    const { member } = entry;
    const preferred = preferredById.get(member.userId) ?? entry;
    const held = confirmed?.get(member.userId);
    const retained = held && samePresentation(held.member, preferred.member) ? held : undefined;
    const alternate = personLabelAlternate(
      preferred.text.slice(0, preferred.nameEnd), preferred.text.slice(preferred.nameEnd), preferred.member.disambiguation,
    );
    return { id: member.userId, text: preferred.text, alternate: alternate?.text, preferred, retained, alternateName: alternate?.name };
  });
  const preferredLabels = preferDistinctLabels(choices);
  const visibleLabels = disambiguateLabels(choices.map(({ id, text }, index) => ({ id, text: preferredLabels[index] ?? text })));
  const withHeld = choices.map(({ id, text, retained }, index) => {
    const visible = visibleLabels[index] ?? text;
    const held = visible === text ? retained : undefined;
    return { id, text: held?.text ?? visible, held };
  });
  const labels = withHeld.some(choice => choice.held) ? disambiguateLabels(withHeld) : visibleLabels;
  const notations = choices.map(({ preferred, alternate, alternateName }, index): PersonNotation => {
    const text = labels[index] ?? preferred.text;
    const split = withHeld[index]?.held?.parts[0].length ??
      (alternate && preferredLabels[index] === alternate ? alternateName?.length : undefined) ?? preferred.nameEnd;
    return { member: preferred.member, text, parts: [text.slice(0, split), text.slice(split)], suffixed: text !== preferred.text };
  });

  return { selected: notations.slice(0, selected.length), results: notations.slice(selected.length) };
}

/** The most recent result for a checked ID becomes its snapshot, even after the search is cleared. */
export function usePersonNotations(
  selected: readonly GroupMember[], results: readonly GroupMember[], unavailableName: string,
  initial: readonly PersonNotation[] = [],
) {
  const [history, setHistory] = useState(() => ({
    results, confirmed: new Map(initial.map(notation => [notation.member.userId, notation])),
  }));
  const notations = useMemo(() => personNotations(selected, results, unavailableName, history.confirmed),
    [selected, results, unavailableName, history.confirmed]);
  if (results.length > 0 && history.results !== results) {
    const currentIds = new Set(results.map(member => member.userId));
    const confirmed = new Map(history.confirmed);
    for (const [index, notation] of notations.selected.entries()) {
      const { member } = notation;
      const previous = confirmed.get(member.userId)?.member ?? selected[index];
      if (currentIds.has(member.userId) && previous && !samePresentation(previous, member)) {
        const [fresh] = personNotations([member], [], unavailableName).selected;
        if (fresh) confirmed.set(member.userId, fresh);
      }
    }
    setHistory({ results, confirmed });
  }
  const remember = (notation: PersonNotation, { checked }: { checked: boolean }) => {
    setHistory(current => {
      const confirmed = new Map(current.confirmed);
      if (checked) confirmed.set(notation.member.userId, notation);
      else confirmed.delete(notation.member.userId);
      return { ...current, confirmed };
    });
  };
  return { ...notations, remember };
}

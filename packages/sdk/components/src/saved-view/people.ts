import { disambiguateLabels, personFallbackLabel, type GroupMember } from '@ap/contracts';

/** Adds or removes one person by id; the list keeps its order and never holds a person twice. */
export function toggleMember(list: readonly GroupMember[], member: GroupMember): GroupMember[] {
  return list.some(item => item.userId === member.userId) ? list.filter(item => item.userId !== member.userId) : [...list, member];
}

export function prepareMemberLabels(
  selected: readonly GroupMember[],
  results: readonly GroupMember[],
  unavailableName: string,
) {
  const entries = [...selected, ...results].map((member, index) => {
    const displayName = personFallbackLabel({ id: member.userId, displayName: member.displayName, unavailableText: unavailableName });
    const affiliation = personFallbackLabel({ id: member.userId, displayName: member.affiliation, unavailableText: '' });
    const text = affiliation ? `${displayName} (${affiliation})` : displayName;
    return { member, displayName, affiliation, text, isResult: index >= selected.length };
  });

  // A current search result supplies the shared label for a person with a stale selected snapshot.
  const preferredById = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    const id = entry.member.userId;
    const current = preferredById.get(id);
    if (!current || (entry.isResult === current.isResult ? entry.text < current.text : entry.isResult)) {
      preferredById.set(id, entry);
    }
  }
  const labels = disambiguateLabels(entries.map(({ member, text, displayName, affiliation, isResult }) => ({
    id: member.userId,
    text: preferredById.get(member.userId)?.text ?? text,
    presentation: {
      visibleText: isResult && affiliation ? `${displayName} ${affiliation}` : text,
      label: text,
    },
  })));
  const displayResults = entries.slice(selected.length).map(({ member, displayName, affiliation, text }, index) => {
    const label = labels[selected.length + index] ?? text;
    return { member, displayName, affiliation, label, labelChanged: label !== text };
  });
  return { displayResults, knownLabels: labels.slice(0, selected.length) };
}

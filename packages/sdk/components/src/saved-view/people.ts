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
  const entries = [...selected, ...results].map(member => {
    const displayName = personFallbackLabel({ id: member.userId, displayName: member.displayName, unavailableText: unavailableName });
    const affiliation = personFallbackLabel({ id: member.userId, displayName: member.affiliation, unavailableText: '' });
    const text = affiliation ? `${displayName} (${affiliation})` : displayName;
    return { id: member.userId, text, member, displayName, affiliation };
  });
  const labels = disambiguateLabels(entries);
  const displayResults = entries.slice(selected.length).map(({ member, displayName, affiliation, text }, index) => {
    const label = labels[selected.length + index] ?? text;
    return { member, displayName, affiliation, label, labelChanged: label !== text };
  });
  return { displayResults, knownLabels: labels.slice(0, selected.length) };
}

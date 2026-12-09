import { rounds } from './fixtures';

let lookup: (modelId: string, softwareId: string) => string | null = () => null;

export function setProjectMockSoftwareLookup(next: typeof lookup) {
  lookup = next;
}

export function catalogSoftwareLabel(modelId: string, softwareId: string | null): string | null {
  return softwareId === null ? null : lookup(modelId, softwareId);
}

export function roundSoftwareLabel(roundId: string): string | null {
  const round = rounds.find(candidate => candidate.id === roundId);
  return round ? catalogSoftwareLabel(round.ownerModelId, round.ownerSoftwareId) : null;
}

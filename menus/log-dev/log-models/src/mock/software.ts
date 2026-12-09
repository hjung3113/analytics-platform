import { rounds } from './fixtures';

type SoftwareVersion = { id: string; versionLabel: string };
type SoftwareCatalog = (modelId: string) => readonly SoftwareVersion[];
let readCatalog: SoftwareCatalog = () => [];

export function setProjectMockSoftwareCatalog(read: SoftwareCatalog) {
  readCatalog = read;
}

export function catalogSoftwareVersions(modelId: string) {
  return readCatalog(modelId);
}

export function catalogSoftwareLabel(modelId: string, softwareId: string | null): string | null {
  if (softwareId === null) return null;
  const canonicalId = softwareId.toLowerCase();
  return catalogSoftwareVersions(modelId).find(version => version.id === softwareId || version.id === canonicalId)?.versionLabel ?? null;
}

export function roundSoftwareLabel(roundId: string): string | null {
  const round = rounds.find(candidate => candidate.id === roundId);
  return round ? catalogSoftwareLabel(round.ownerModelId, round.ownerSoftwareId) : null;
}

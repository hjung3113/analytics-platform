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

export function findCatalogSoftware(modelId: string, softwareId: string) {
  const lookupId = softwareId.toLowerCase();
  return catalogSoftwareVersions(modelId).find(version => version.id.toLowerCase() === lookupId);
}

export function catalogSoftwareLabel(modelId: string, softwareId: string | null): string | null {
  if (softwareId === null) return null;
  return findCatalogSoftware(modelId, softwareId)?.versionLabel ?? null;
}

export function roundSoftwareLabel(roundId: string): string | null {
  const round = rounds.find(candidate => candidate.id === roundId);
  return round ? catalogSoftwareLabel(round.ownerModelId, round.ownerSoftwareId) : null;
}

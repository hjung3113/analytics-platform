import { projects, rounds } from './fixtures';

type SoftwareVersion = { id: string; versionLabel: string };
type SoftwareCatalog = (modelId: string, softwareId?: string) => readonly SoftwareVersion[];
let readCatalog: SoftwareCatalog = () => [];

export function setProjectMockSoftwareCatalog(read: (modelId: string) => readonly SoftwareVersion[]) {
  readCatalog = read;
}

export function setProjectMockSoftwareLookup(lookup: (modelId: string, softwareId: string) => string | null) {
  // Isolated lifecycle tests supply a point lookup; their projects provide the IDs for a hierarchy read.
  readCatalog = (modelId, softwareId) => {
    const ids = softwareId === undefined
      ? new Set(projects.filter(project => project.modelId === modelId).map(project => project.softwareId))
      : [softwareId];
    const versions: SoftwareVersion[] = [];
    for (const id of ids) {
      if (id === null) continue;
      const versionLabel = lookup(modelId, id);
      if (versionLabel !== null) versions.push({ id, versionLabel });
    }
    return versions;
  };
}

export function catalogSoftwareVersions(modelId: string, softwareId?: string) {
  return readCatalog(modelId, softwareId);
}

export function catalogSoftwareLabel(modelId: string, softwareId: string | null): string | null {
  if (softwareId === null) return null;
  const canonicalId = softwareId.toLowerCase();
  return catalogSoftwareVersions(modelId, softwareId).find(version => version.id === softwareId || version.id === canonicalId)?.versionLabel ?? null;
}

export function roundSoftwareLabel(roundId: string): string | null {
  const round = rounds.find(candidate => candidate.id === roundId);
  return round ? catalogSoftwareLabel(round.ownerModelId, round.ownerSoftwareId) : null;
}

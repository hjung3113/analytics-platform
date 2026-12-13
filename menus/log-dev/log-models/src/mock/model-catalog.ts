import type { RoleId } from '@ap/mock-server';
import type { Model } from '../endpoints';
import { findMaterialProject, mockRoundOwnerVisible, models, projects, requests, rounds, type CatalogModel } from './fixtures';
import { mockRoundState } from './round-workspace';

let readCatalog: () => readonly CatalogModel[] = () => [];

export function setLifecycleMockModelCatalog(read: typeof readCatalog) {
  readCatalog = read;
}

export const isOpenMockProject = (project: Pick<(typeof projects)[number], 'nextStages'>) => project.nextStages.length > 0;

export function readCatalogModels(): CatalogModel[] {
  const catalog = new Map(models.map(model => [model.id, model]));
  // Catalog data wins for shared IDs. Standalone and mock-only fixtures keep their identity.
  for (const model of readCatalog()) catalog.set(model.id, model);
  return [...catalog.values()];
}

export function readModels(actor: RoleId, { includeClosedProjects = false } = {}): Model[] {
  return readCatalogModels().map(model => {
    const candidates = projects.filter(project => project.modelId === model.id && findMaterialProject(project.id, actor));
    const project = candidates.find(isOpenMockProject) ?? (includeClosedProjects ? candidates.at(-1) : undefined);
    if (!project) return { ...model, project: null, validation: 'none', pendingRequests: 0, gateDecision: null };

    const projectRounds = rounds.filter(round => round.projectId === project.id && mockRoundOwnerVisible(round, actor));
    const roundIds = new Set(projectRounds.map(round => round.id));
    const round = projectRounds.sort((a, b) => b.seq - a.seq)[0];
    const pendingRequests = requests.filter(request => roundIds.has(request.roundId) && (request.state === 'queued' || request.state === 'claimed')).length;
    const { validation, gateDecision } = round ? mockRoundState(round).summary : { validation: 'none', gateDecision: null };
    return { ...model, validation, pendingRequests, gateDecision, project: {
      projectId: project.id, stage: project.stage, latestRound: round ? { id: round.id, seq: round.seq, status: round.status } : null,
    } };
  });
}

import type { RoleId } from '@ap/mock-server';
import type { Model } from '../endpoints';
import { events, findMaterialProject, isMockProjectEventVisible, mockRoundOwnerVisible, models, projects, requests, roundEvidenceRefs, rounds, type CatalogModel } from './fixtures';
import { mockIssueActivityTimestamps } from './issues';
import { mockProjectMaterialActivityTimestamps } from './project-materials';
import { mockRoundState } from './round-workspace';
import { mockVfActivityTimestamps } from './vf-review/model';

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

export function mockModelCodeKey(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toUpperCase();
}

export function compareMockModelCode(left: string, right: string): number {
  const a = mockModelCodeKey(left);
  const b = mockModelCodeKey(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Latest visible write timestamp (epoch ms) for one development project, matching the server's `projectActivity` sort. */
export function mockProjectActivityAt(projectId: string | undefined, actor: RoleId): number | null {
  if (!projectId) return null;
  const project = findMaterialProject(projectId, actor);
  if (!project) return null;

  const times: string[] = [];
  for (const event of events) {
    if (!isMockProjectEventVisible(event, project.id, actor)) continue;
    times.push(event.at);
  }
  for (const timestamp of mockProjectMaterialActivityTimestamps(project.id)) times.push(timestamp);

  const visibleRounds = rounds.filter(round => round.projectId === project.id && mockRoundOwnerVisible(round, actor));
  const visibleRoundIds = new Set(visibleRounds.map(round => round.id));
  for (const round of visibleRounds) {
    times.push(round.createdAt);
    if (round.closedAt) times.push(round.closedAt);
    for (const decision of round.gateDecisions) times.push(decision.at);
    for (const ref of roundEvidenceRefs) {
      if (ref.roundId === round.id) times.push(ref.at);
    }
  }

  const visibleRequestIds = new Set<string>();
  for (const request of requests) {
    if (!visibleRoundIds.has(request.roundId)) continue;
    visibleRequestIds.add(request.id);
    times.push(request.createdAt);
    if (request.updatedAt) times.push(request.updatedAt);
    if (request.endedAt) times.push(request.endedAt);
    if (request.lastHeartbeatAt) times.push(request.lastHeartbeatAt);
    for (const attempt of request.attempts) {
      times.push(attempt.startedAt);
      if (attempt.endedAt) times.push(attempt.endedAt);
    }
  }
  for (const timestamp of mockVfActivityTimestamps(visibleRequestIds, project.id, visibleRoundIds)) times.push(timestamp);
  for (const timestamp of mockIssueActivityTimestamps(project.id, visibleRoundIds)) times.push(timestamp);

  let latest: number | null = null;
  for (const iso of times) {
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed) && (latest === null || parsed > latest)) latest = parsed;
  }
  return latest;
}
